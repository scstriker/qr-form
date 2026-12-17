import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type {
  FieldSchema,
  FormTemplate,
  PublicFormStatusResponse,
  SubmitReceiptResponse,
  UploadedFileRef,
} from '../../../shared/schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FORM_TEMPLATE,
  MAX_SUBMIT_PAYLOAD_BYTES,
  MAX_ZIP_UPLOAD_BYTES,
  PROJECT_QUOTA_LIMIT_BYTES,
} from '../../../shared/template';
import { validateSubmissionPayload } from '../../../shared/validator';
import { createRateLimitMiddleware } from '../middleware/rate-limit';
import type { AppD1PreparedStatement, Env } from '../types';
import {
  buildR2ObjectKey,
  generateReceipt,
  sha256Hex,
  validateAndSanitizeZipFileName,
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

interface AccountedBytesRow {
  accounted_bytes: number | null;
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

const MIN_NON_EMPTY_ZIP_BYTES = 98; // 30B LFH + 46B CDH + 22B EOCD (rejects 22B empty ZIP)
const UPLOAD_LEASE_TTL_SECONDS = 900; // 15-minute reservation lease
const MAX_USER_AGENT_CHARS = 300;
const EFFECTIVE_MAX_ZIP_BYTES = Math.min(MAX_UPLOAD_BYTES, MAX_ZIP_UPLOAD_BYTES);

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SELECT_CONFIG_SQL = `
  SELECT slug, title, notice, is_open, closes_at, updated_at
  FROM collection_config
  WHERE id = 1
`;

const SELECT_ACCOUNTED_BYTES_SQL = `
  SELECT COALESCE(SUM(size_bytes), 0) AS accounted_bytes
  FROM files
`;

const RESERVE_ZIP_QUOTA_SQL = `
  INSERT INTO files (
    file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at
  )
  SELECT ?1, ?2, ?3, ?4, 'application/zip', ?5, 'uploading', ?6, ?7
  WHERE (SELECT COALESCE(SUM(size_bytes), 0) FROM files) + ?5 <= ?8
`;

const SELECT_SUBMISSION_BY_KEY_SQL = `
  SELECT seq, receipt, payload_hash, submitted_at
  FROM submissions
  WHERE request_key = ?1
`;

function isCollectionOpen(row: CollectionConfigRow, nowSec: number): boolean {
  return row.is_open === 1 && (row.closes_at === null || row.closes_at > nowSec);
}

function findEvidenceZipField(
  template: FormTemplate,
  fieldId: string,
): FieldSchema | undefined {
  if (fieldId !== EVIDENCE_ZIP_FIELD_ID) {
    return undefined;
  }
  return template.fields.find((f) => f.id === fieldId && f.type === 'file');
}

type HeaderPrecheckOutcome =
  | { ok: true; contentLength: number }
  | { ok: false; status: ContentfulStatusCode; code: string; error: string };

function precheckZipUploadHeaders(params: {
  contentLengthHeader: string | null;
  contentEncodingHeader: string | null;
  contentTypeHeader: string | null;
  maxBytes: number;
}): HeaderPrecheckOutcome {
  const { contentLengthHeader, contentEncodingHeader, contentTypeHeader, maxBytes } = params;

  if (
    contentEncodingHeader !== null &&
    contentEncodingHeader.trim() !== '' &&
    contentEncodingHeader.trim().toLowerCase() !== 'identity'
  ) {
    return {
      ok: false,
      status: 415,
      code: 'UNSUPPORTED_CONTENT_ENCODING',
      error: '错误：不支持带压缩编码的上传请求，请直接发送原始二进制流',
    };
  }

  if (
    contentTypeHeader !== null &&
    contentTypeHeader.trim().toLowerCase().startsWith('multipart/form-data')
  ) {
    return {
      ok: false,
      status: 415,
      code: 'MULTIPART_NOT_SUPPORTED',
      error: '错误：上传接口不接受 multipart/form-data，请直接发送原始二进制文件流',
    };
  }

  if (contentLengthHeader === null || contentLengthHeader.trim() === '') {
    return {
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
      error: '错误：缺少 Content-Length 请求头，请重新选择压缩包上传',
    };
  }

  const trimmedLength = contentLengthHeader.trim();
  if (/^0+$/.test(trimmedLength)) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_FILE',
      error: '错误：上传文件字节数不能为 0，不能上传空文件',
    };
  }

  if (!/^\d+$/.test(trimmedLength)) {
    return {
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
      error: '错误：Content-Length 请求头必须为有效的十进制正整数',
    };
  }

  const contentLength = Number(trimmedLength);
  if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
    return {
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
      error: '错误：Content-Length 请求头超出安全正整数范围',
    };
  }

  if (contentLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: 'FILE_TOO_LARGE',
      error: '错误：压缩包超过 50 MB 上限，请精简或分卷压缩后重试',
    };
  }

  if (contentLength < MIN_NON_EMPTY_ZIP_BYTES) {
    return {
      ok: false,
      status: 415,
      code: 'EMPTY_OR_INVALID_ZIP',
      error: '错误：压缩包为空或体积不足合法 ZIP 最小结构长度',
    };
  }

  return { ok: true, contentLength };
}

async function markDeletingAndTryReclaimR2(
  env: Env,
  fileId: string,
  r2Key: string,
): Promise<void> {
  await env.DB.prepare(`UPDATE files SET status = 'deleting' WHERE file_id = ?1`)
    .bind(fileId)
    .run();

  let r2DeleteConfirmed = false;
  try {
    await env.FILES_BUCKET.delete(r2Key);
    r2DeleteConfirmed = true;
  } catch {
    // R2 delete unconfirmed: retain `status = 'deleting'` row in D1 so bytes remain accounted
    // against the 5 GB project quota until background cleanup succeeds.
    r2DeleteConfirmed = false;
  }

  if (r2DeleteConfirmed) {
    await env.DB.prepare(
      `DELETE FROM files WHERE file_id = ?1 AND status = 'deleting'`,
    )
      .bind(fileId)
      .run();
  }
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
 * Public Form, Atomic 5 GB Quota-Reserved ZIP Streaming Upload & Ready-Only Atomic Submit Router (`/api/v1`).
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
    const [row, quotaRow] = await Promise.all([
      c.env.DB.prepare(SELECT_CONFIG_SQL).first<CollectionConfigRow>(),
      c.env.DB.prepare(SELECT_ACCOUNTED_BYTES_SQL).first<AccountedBytesRow>(),
    ]);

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
    const accountedBytes = Math.max(0, Number(quotaRow?.accounted_bytes ?? 0));
    const remainingBytes = Math.max(0, PROJECT_QUOTA_LIMIT_BYTES - accountedBytes);

    const response: PublicFormStatusResponse = {
      slug: row.slug,
      title: row.title || template.title,
      subtitle: template.subtitle,
      notice: row.notice ?? '',
      isOpen: isCollectionOpen(row, nowSec),
      closesAt: row.closes_at,
      serverTime: nowSec,
      template,
      quota: {
        quotaLimitBytes: PROJECT_QUOTA_LIMIT_BYTES,
        remainingBytes,
        canUpload: remainingBytes > 0,
      },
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

    const openCheckSec = Math.floor(Date.now() / 1000);
    if (!isCollectionOpen(config, openCheckSec)) {
      return c.json(
        {
          code: 'COLLECTION_CLOSED',
          error: '错误：当前表单已暂停或截止收集',
        },
        410,
      );
    }

    const field = findEvidenceZipField(template, fieldId);
    if (!field) {
      return c.json(
        {
          code: 'INVALID_FILE_FIELD',
          error: '错误：无效的附件字段标识',
        },
        400,
      );
    }

    const nameCheck = validateAndSanitizeZipFileName(rawFileName);
    if (!nameCheck.valid) {
      return c.json(
        {
          code: 'INVALID_FILE_EXTENSION',
          error: nameCheck.error,
        },
        415,
      );
    }

    const precheck = precheckZipUploadHeaders({
      contentLengthHeader,
      contentEncodingHeader,
      contentTypeHeader,
      maxBytes: EFFECTIVE_MAX_ZIP_BYTES,
    });
    if (!precheck.ok) {
      return c.json(
        {
          code: precheck.code,
          error: precheck.error,
        },
        precheck.status,
      );
    }

    if (!c.req.raw.body) {
      return c.json(
        {
          code: 'EMPTY_BODY',
          error: '错误：请求体为空，未接收到文件数据',
        },
        400,
      );
    }

    const { contentLength } = precheck;
    const fileId = crypto.randomUUID();
    const r2Key = buildR2ObjectKey(fileId, 'zip');
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + UPLOAD_LEASE_TTL_SECONDS;

    // Single-statement conditional atomic quota reservation in D1 (no SELECT-then-INSERT race)
    const reserveRes = await c.env.DB.prepare(RESERVE_ZIP_QUOTA_SQL)
      .bind(
        fileId,
        r2Key,
        field.id,
        nameCheck.sanitizedName,
        contentLength,
        nowSec,
        expiresAt,
        PROJECT_QUOTA_LIMIT_BYTES,
      )
      .run();

    if (Number(reserveRes.meta?.changes ?? 0) === 0) {
      return c.json(
        {
          code: 'PROJECT_QUOTA_EXCEEDED',
          error:
            '错误：项目附件存储空间不足（总上限 5 GB），请移除附件后继续提交文字答卷',
        },
        507 as ContentfulStatusCode,
      );
    }

    let uploaded: Awaited<ReturnType<typeof streamValidatedUploadToR2>>;
    try {
      uploaded = await streamValidatedUploadToR2({
        body: c.req.raw.body,
        contentLengthHeader,
        contentEncodingHeader,
        contentTypeHeader,
        fileName: nameCheck.sanitizedName,
        maxBytes: EFFECTIVE_MAX_ZIP_BYTES,
        bucket: c.env.FILES_BUCKET,
        r2Key,
      });
    } catch (err) {
      if (err instanceof UploadValidationError && !err.r2Written) {
        await c.env.DB.prepare(
          `DELETE FROM files WHERE file_id = ?1 AND status = 'uploading'`,
        )
          .bind(fileId)
          .run();
      } else {
        await markDeletingAndTryReclaimR2(c.env, fileId, r2Key);
      }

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

    const finalizeRes = await c.env.DB.prepare(
      `UPDATE files
       SET status = 'ready', expires_at = NULL
       WHERE file_id = ?1 AND status = 'uploading'`,
    )
      .bind(fileId)
      .run();

    if (Number(finalizeRes.meta?.changes ?? 0) !== 1) {
      await markDeletingAndTryReclaimR2(c.env, fileId, r2Key);
      return c.json(
        {
          code: 'UPLOAD_EXPIRED',
          error: '错误：上传会话已超时失效，请重新上传压缩包',
        },
        409,
      );
    }

    const ref: UploadedFileRef = {
      fileId,
      fieldId: field.id,
      originalName: nameCheck.sanitizedName,
      mimeType: 'application/zip',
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
      if (Number.isFinite(parsedLen) && parsedLen > MAX_SUBMIT_PAYLOAD_BYTES) {
        return c.json(
          {
            code: 'PAYLOAD_TOO_LARGE',
            error: '错误：提交报文体积超过 256 KiB 上限',
          },
          413,
        );
      }
    }

    const rawBody = await c.req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_SUBMIT_PAYLOAD_BYTES) {
      return c.json(
        {
          code: 'PAYLOAD_TOO_LARGE',
          error: '错误：提交报文体积超过 256 KiB 上限',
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

    // Step 4: Atomic DB.batch insert + M2M submission_files binding (`status = 'ready'` enforced)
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
        null,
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
                  (SELECT f.file_id FROM files f
                   WHERE f.file_id = json_extract(j.value, '$.fileId')
                     AND f.field_id = json_extract(j.value, '$.fieldId')
                     AND f.status = 'ready'),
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
