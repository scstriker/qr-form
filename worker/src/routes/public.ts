import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type {
  FieldSchema,
  FormTemplate,
  PublicFormStatusResponse,
  SubmitReceiptResponse,
  UploadedFileRef,
} from '../../../shared/schema-types';
import { FORM_TEMPLATE } from '../../../shared/template';
import { validateSubmissionPayload } from '../../../shared/validator';
import { createRateLimitMiddleware } from '../middleware/rate-limit';
import type { AppD1PreparedStatement, Env } from '../types';
import {
  buildR2ObjectKey,
  decodeAndSanitizeFileName,
  generateReceipt,
  sha256Hex,
} from '../utils/receipt';
import {
  MAX_UPLOAD_BYTES,
  UploadValidationError,
  streamValidatedUploadToR2,
} from '../utils/stream-upload';

interface CollectionConfigRow {
  slug: string;
  title: string;
  notice: string;
  is_open: number;
  closes_at: number | null;
  updated_at: number;
}

interface ExistingSubmissionRow {
  seq: number;
  receipt: string;
  payload_hash: string;
  submitted_at: number;
}

interface InsertedSubmissionRow {
  seq: number;
  receipt: string;
  submitted_at: number;
}

const MAX_SUBMIT_BODY_BYTES = 65_536; // 64 KiB
const MAX_USER_AGENT_CHARS = 300;
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SELECT_CONFIG_SQL = `
  SELECT slug, title, notice, is_open, closes_at, updated_at
  FROM collection_config
  WHERE id = 1
`;

const SELECT_SUBMISSION_BY_KEY_SQL = `
  SELECT seq, receipt, payload_hash, submitted_at
  FROM submissions
  WHERE request_key = ?1
`;

function isCollectionOpen(row: CollectionConfigRow, nowSec: number): boolean {
  return row.is_open === 1 && (row.closes_at === null || row.closes_at > nowSec);
}

function findFileField(template: FormTemplate, fieldId: string): FieldSchema | undefined {
  return template.fields.find((f) => f.id === fieldId && f.type === 'file');
}

function isSqliteConstraintError(err: unknown): boolean {
  if (!err) return false;
  const code =
    typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  return (
    /SQLITE_CONSTRAINT/i.test(code) ||
    /SQLITE_CONSTRAINT/i.test(message) ||
    /constraint\s+failed/i.test(message)
  );
}

/**
 * Public Form, Binary Streaming Upload & Atomic Idempotent Submit Router (`/api/v1`).
 * Exposes ZERO file-reading routes (Contract 1 / CVE-2026-111646 immunity).
 */
export function createPublicRoutes(
  template: FormTemplate = FORM_TEMPLATE,
): Hono<{ Bindings: Env }> {
  const router = new Hono<{ Bindings: Env }>();

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });

  router.get('/form/:slug', async (c) => {
    const slug = c.req.param('slug');
    const row = await c.env.DB.prepare(SELECT_CONFIG_SQL).first<CollectionConfigRow>();

    if (!row || row.slug !== slug) {
      return c.json(
        {
          code: 'FORM_NOT_FOUND',
          error: '错误：未找到对应的征集表单',
        },
        404,
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const response: PublicFormStatusResponse = {
      slug: row.slug,
      title: row.title || template.title,
      subtitle: template.subtitle,
      notice: row.notice ?? '',
      isOpen: isCollectionOpen(row, nowSec),
      closesAt: row.closes_at,
      serverTime: nowSec,
      template,
    };

    return c.json(response, 200);
  });

  router.post('/files', createRateLimitMiddleware('UPLOAD_LIMIT'), async (c) => {
    const slug = (c.req.header('x-form-slug') ?? '').trim();
    const fieldId = (c.req.header('x-field-id') ?? '').trim();
    const rawFileName = c.req.header('x-file-name');
    const contentLengthHeader = c.req.header('content-length') ?? null;
    const contentEncodingHeader = c.req.header('content-encoding') ?? null;
    const contentTypeHeader = c.req.header('content-type') ?? null;

    const config = await c.env.DB.prepare(SELECT_CONFIG_SQL).first<CollectionConfigRow>();

    if (!slug || !config || config.slug !== slug) {
      return c.json(
        {
          code: 'FORM_NOT_FOUND',
          error: '错误：未找到对应的征集表单',
        },
        404,
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (!isCollectionOpen(config, nowSec)) {
      return c.json(
        {
          code: 'COLLECTION_CLOSED',
          error: '错误：当前表单已暂停或截止收集',
        },
        410,
      );
    }

    const field = findFileField(template, fieldId);
    if (!field) {
      return c.json(
        {
          code: 'INVALID_FILE_FIELD',
          error: '错误：无效的附件字段标识',
        },
        400,
      );
    }

    const maxBytes = Math.min(
      MAX_UPLOAD_BYTES,
      Math.floor((field.maxSizeMB ?? 20) * 1_000_000),
    );
    const allowedAccept: ('image' | 'pdf')[] =
      field.accept && field.accept.length > 0 ? [...field.accept] : ['image', 'pdf'];

    const fileId = crypto.randomUUID();
    const originalName = decodeAndSanitizeFileName(rawFileName);

    let uploaded: Awaited<ReturnType<typeof streamValidatedUploadToR2>>;
    try {
      uploaded = await streamValidatedUploadToR2({
        body: c.req.raw.body,
        contentLengthHeader,
        contentEncodingHeader,
        contentTypeHeader,
        allowedAccept,
        maxBytes,
        bucket: c.env.FILES_BUCKET,
        buildR2Key: (ext) => buildR2ObjectKey(fileId, ext),
      });
    } catch (err) {
      if (err instanceof UploadValidationError) {
        return c.json(
          {
            code: err.code,
            error: err.message,
          },
          err.status as ContentfulStatusCode,
        );
      }
      throw err;
    }

    const uploadedAt = Math.floor(Date.now() / 1000);
    try {
      await c.env.DB.prepare(
        `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
        .bind(
          fileId,
          uploaded.r2Key,
          field.id,
          originalName,
          uploaded.mimeType,
          uploaded.sizeBytes,
          uploadedAt,
        )
        .run();
    } catch (dbErr) {
      await c.env.FILES_BUCKET.delete(uploaded.r2Key).catch(() => {});
      throw dbErr;
    }

    const ref: UploadedFileRef = {
      fileId,
      fieldId: field.id,
      originalName,
      mimeType: uploaded.mimeType,
      sizeBytes: uploaded.sizeBytes,
    };

    return c.json(ref, 201);
  });

  router.post('/form/:slug/submit', createRateLimitMiddleware('SUBMIT_LIMIT'), async (c) => {
    const slug = c.req.param('slug');
    const rawIdempotencyHeader = (c.req.header('idempotency-key') ?? '').trim();

    if (!UUID_V4_REGEX.test(rawIdempotencyHeader)) {
      return c.json(
        {
          code: 'INVALID_IDEMPOTENCY_KEY',
          error: '错误：缺少有效的幂等提交标识',
        },
        400,
      );
    }
    const idempotencyKey = rawIdempotencyHeader.toLowerCase();

    const declaredLength = c.req.header('content-length');
    if (declaredLength !== undefined) {
      const parsedLen = Number(declaredLength);
      if (Number.isFinite(parsedLen) && parsedLen > MAX_SUBMIT_BODY_BYTES) {
        return c.json(
          {
            code: 'PAYLOAD_TOO_LARGE',
            error: '错误：提交报文体积超过 64 KiB 上限',
          },
          413,
        );
      }
    }

    const rawBody = await c.req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_SUBMIT_BODY_BYTES) {
      return c.json(
        {
          code: 'PAYLOAD_TOO_LARGE',
          error: '错误：提交报文体积超过 64 KiB 上限',
        },
        413,
      );
    }

    const payloadHash = await sha256Hex(rawBody);

    // Step 1: Verify form slug & pre-check Idempotency-Key BEFORE open/closed check
    const [config, existing] = await Promise.all([
      c.env.DB.prepare(SELECT_CONFIG_SQL).first<CollectionConfigRow>(),
      c.env.DB.prepare(SELECT_SUBMISSION_BY_KEY_SQL)
        .bind(idempotencyKey)
        .first<ExistingSubmissionRow>(),
    ]);

    if (!config || config.slug !== slug) {
      return c.json(
        {
          code: 'FORM_NOT_FOUND',
          error: '错误：未找到对应的征集表单',
        },
        404,
      );
    }

    if (existing) {
      if (existing.payload_hash === payloadHash) {
        const idempotentResponse: SubmitReceiptResponse = {
          receipt: existing.receipt,
          seq: existing.seq,
          submittedAt: existing.submitted_at,
          idempotent: true,
        };
        return c.json(idempotentResponse, 200);
      }
      return c.json(
        {
          code: 'IDEMPOTENCY_KEY_CONFLICT',
          error: '错误：提交幂等键与报文内容不一致，请重新提交',
        },
        409,
      );
    }

    // Step 2: Open window check for new Idempotency-Key
    const nowSec = Math.floor(Date.now() / 1000);
    if (!isCollectionOpen(config, nowSec)) {
      return c.json(
        {
          code: 'COLLECTION_CLOSED',
          error: '错误：当前表单已暂停或截止收集',
        },
        410,
      );
    }

    // Step 3: Parse JSON & run isomorphic Zod validator
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return c.json(
        {
          code: 'INVALID_JSON',
          error: '错误：提交报文不是合法的 JSON 格式',
        },
        400,
      );
    }

    const validation = validateSubmissionPayload(template, parsedBody);
    if (!validation.success) {
      return c.json(
        {
          code: 'VALIDATION_FAILED',
          error: validation.message,
          fieldErrors: validation.fieldErrors,
        },
        422,
      );
    }

    const validData = validation.data;

    // Step 4: Atomic DB.batch insert + M2M submission_files binding
    const receipt = generateReceipt();
    const clientUa = (c.req.header('user-agent') ?? '').slice(0, MAX_USER_AGENT_CHARS);

    const batchStmts: AppD1PreparedStatement[] = [
      c.env.DB.prepare(
        `INSERT INTO submissions (receipt, request_key, payload_hash, previous_receipt, answers_json, status, client_ua, submitted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?7)`,
      ).bind(
        receipt,
        idempotencyKey,
        payloadHash,
        validData.previousReceipt ?? null,
        JSON.stringify(validData.answers),
        clientUa,
        nowSec,
      ),
    ];

    if (validData.files.length > 0) {
      batchStmts.push(
        c.env.DB.prepare(
          `INSERT INTO submission_files (submission_seq, file_id, ordinal)
           SELECT (SELECT seq FROM submissions WHERE request_key = ?1),
                  (SELECT f.file_id FROM files f WHERE f.file_id = json_extract(j.value, '$.fileId') AND f.field_id = json_extract(j.value, '$.fieldId')),
                  CAST(j.key AS INTEGER)
           FROM json_each(?2) AS j`,
        ).bind(idempotencyKey, JSON.stringify(validData.files)),
      );
    }

    batchStmts.push(
      c.env.DB.prepare(
        `SELECT seq, receipt, submitted_at FROM submissions WHERE request_key = ?1`,
      ).bind(idempotencyKey),
    );

    let batchResults;
    try {
      batchResults = await c.env.DB.batch<InsertedSubmissionRow>(batchStmts);
    } catch (err) {
      const raced = await c.env.DB.prepare(SELECT_SUBMISSION_BY_KEY_SQL)
        .bind(idempotencyKey)
        .first<ExistingSubmissionRow>();

      if (raced) {
        if (raced.payload_hash === payloadHash) {
          return c.json(
            {
              receipt: raced.receipt,
              seq: raced.seq,
              submittedAt: raced.submitted_at,
              idempotent: true,
            } satisfies SubmitReceiptResponse,
            200,
          );
        }
        return c.json(
          {
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: '错误：提交幂等键与报文内容不一致，请重新提交',
          },
          409,
        );
      }

      if (validData.files.length > 0 && isSqliteConstraintError(err)) {
        return c.json(
          {
            code: 'ATTACHMENT_INVALID',
            error: '错误：所提交的附件不存在或字段不匹配，请重新上传后再试',
          },
          422,
        );
      }

      throw err;
    }

    const selectResult = batchResults[batchResults.length - 1];
    const inserted = selectResult?.results?.[0];
    const seq = inserted?.seq ?? Number(batchResults[0]?.meta?.last_row_id ?? 0);

    const createdResponse: SubmitReceiptResponse = {
      receipt: inserted?.receipt ?? receipt,
      seq,
      submittedAt: inserted?.submitted_at ?? nowSec,
    };

    return c.json(createdResponse, 201);
  });

  return router;
}
