import { Hono } from 'hono';
import { z } from 'zod';
import type {
  AdminCollectionConfig,
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  SubmissionAttachmentItem,
  SubmissionStatus,
} from '../../../shared/schema-types';
import type { Env } from '../types';

interface ConfigDbRow {
  slug: string;
  title: string;
  notice: string;
  is_open: number;
  closes_at: number | null;
  updated_at: number;
}

interface SubmissionDbRow {
  seq: number;
  receipt: string;
  previous_receipt: string | null;
  answers_json: string;
  status: SubmissionStatus;
  submitted_at: number;
  deleted_at: number | null;
}

interface JoinedAttachmentDbRow {
  submission_seq: number;
  ordinal: number;
  file_id: string;
  field_id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
}

interface FileMetadataDbRow {
  file_id: string;
  r2_key: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
}

const ORPHAN_TTL_SECONDS = 172_800; // 48 hours
const BEIJING_OFFSET_SEC = 8 * 3600;
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const patchConfigSchema = z.object({
  isOpen: z.boolean().optional(),
  closesAt: z.number().int().positive().nullable().optional(),
  notice: z.string().max(1000).optional(),
  title: z.string().trim().min(1).max(120).optional(),
});

const bulkStatusSchema = z.object({
  seqs: z.array(z.number().int().positive()).min(1).max(1000),
  status: z.enum(['active', 'deleted']),
});

function buildAsciiFallbackFilename(originalName: string): string {
  const ascii = originalName
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\/:*?<>|]/g, '_')
    .trim();
  return ascii.length > 0 ? ascii : 'attachment';
}

/**
 * Admin Read-Only Management Routes (`/admin/api/v1`).
 *
 * Strictly enforces:
 * - Read-only enterprise answers (zero endpoints mutating `submissions.answers_json`);
 * - Contract 3 D1 SQL rules: `json_each(?)` for all multi-ID queries/updates, `instr(..., ?) > 0`
 *   instead of wildcard `LIKE`, and 2-step cursor pagination without 1:N JOIN row loss;
 * - Contract 6 attachment headers (`nosniff`, strict `sandbox` CSP, `private, no-store`),
 *   preserving admin visibility for Recycle Bin attachments.
 */
export function createAdminRoutes(): Hono<{
  Bindings: Env;
  Variables: { adminEmail: string };
}> {
  const router = new Hono<{ Bindings: Env; Variables: { adminEmail: string } }>();

  router.get('/overview', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const beijingDayStartSec =
      Math.floor((nowSec + BEIJING_OFFSET_SEC) / 86_400) * 86_400 - BEIJING_OFFSET_SEC;
    const orphanCutoffSec = nowSec - ORPHAN_TTL_SECONDS;

    const [activeRow, todayRow, deletedRow, bytesRow, orphanRow, configRow] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM submissions WHERE status = 'active'`,
      ).first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM submissions WHERE status = 'active' AND submitted_at >= ?1`,
      )
        .bind(beijingDayStartSec)
        .first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM submissions WHERE status = 'deleted'`,
      ).first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM files`,
      ).first<{ total_bytes: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt
         FROM files
         WHERE uploaded_at < ?1
           AND NOT EXISTS (
             SELECT 1 FROM submission_files sf WHERE sf.file_id = files.file_id
           )`,
      )
        .bind(orphanCutoffSec)
        .first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT slug, title, notice, is_open, closes_at, updated_at
         FROM collection_config
         WHERE id = 1`,
      ).first<ConfigDbRow>(),
    ]);

    if (!configRow) {
      return c.json({ code: 'CONFIG_MISSING', error: '错误：系统配置表尚未初始化' }, 500);
    }

    const overview: AdminOverviewResponse = {
      totalActive: Number(activeRow?.cnt ?? 0),
      todayActive: Number(todayRow?.cnt ?? 0),
      totalDeleted: Number(deletedRow?.cnt ?? 0),
      totalFileBytes: Number(bytesRow?.total_bytes ?? 0),
      orphanCandidateCount: Number(orphanRow?.cnt ?? 0),
      config: {
        slug: configRow.slug,
        title: configRow.title,
        notice: configRow.notice,
        isOpen: configRow.is_open === 1,
        closesAt: configRow.closes_at,
        updatedAt: configRow.updated_at,
      },
    };

    return c.json(overview, 200);
  });

  router.patch('/config', async (c) => {
    let rawJson: unknown;
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ code: 'INVALID_JSON', error: '错误：请求体必须为合法 JSON' }, 400);
    }

    const parsed = patchConfigSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json(
        { code: 'INVALID_CONFIG', error: '错误：配置参数格式不正确' },
        400,
      );
    }

    const current = await c.env.DB.prepare(
      `SELECT slug, title, notice, is_open, closes_at, updated_at FROM collection_config WHERE id = 1`,
    ).first<ConfigDbRow>();

    if (!current) {
      return c.json({ code: 'CONFIG_MISSING', error: '错误：系统配置表尚未初始化' }, 500);
    }

    const nextIsOpen =
      parsed.data.isOpen !== undefined ? (parsed.data.isOpen ? 1 : 0) : current.is_open;
    const nextClosesAt =
      parsed.data.closesAt !== undefined ? parsed.data.closesAt : current.closes_at;
    const nextNotice =
      parsed.data.notice !== undefined ? parsed.data.notice.trim() : current.notice;
    const nextTitle =
      parsed.data.title !== undefined ? parsed.data.title.trim() : current.title;
    const nowSec = Math.floor(Date.now() / 1000);

    await c.env.DB.prepare(
      `UPDATE collection_config
       SET title = ?1,
           notice = ?2,
           is_open = ?3,
           closes_at = ?4,
           updated_at = ?5
       WHERE id = 1`,
    )
      .bind(nextTitle, nextNotice, nextIsOpen, nextClosesAt, nowSec)
      .run();

    const updatedConfig: AdminCollectionConfig = {
      slug: current.slug,
      title: nextTitle,
      notice: nextNotice,
      isOpen: nextIsOpen === 1,
      closesAt: nextClosesAt,
      updatedAt: nowSec,
    };

    return c.json(updatedConfig, 200);
  });

  router.get('/submissions', async (c) => {
    const rawStatus = (c.req.query('status') ?? 'active').trim();
    if (rawStatus !== 'active' && rawStatus !== 'deleted') {
      return c.json({ code: 'INVALID_STATUS', error: '错误：无效的数据状态筛选值' }, 400);
    }

    const q = (c.req.query('q') ?? '').trim();
    if (new TextEncoder().encode(q).byteLength > 128) {
      return c.json({ code: 'QUERY_TOO_LONG', error: '错误：检索关键词长度不能超过 128 字节' }, 400);
    }

    const rawCursor = c.req.query('cursor');
    let cursor: number | null = null;
    if (rawCursor !== undefined && rawCursor !== '') {
      const parsedCursor = Number(rawCursor);
      if (!Number.isInteger(parsedCursor) || parsedCursor <= 0) {
        return c.json({ code: 'INVALID_CURSOR', error: '错误：分页游标格式无效' }, 400);
      }
      cursor = parsedCursor;
    }

    const rawMaxSeq = c.req.query('maxSeq');
    let maxSeqParam: number | null = null;
    if (rawMaxSeq !== undefined && rawMaxSeq !== '') {
      const parsedMaxSeq = Number(rawMaxSeq);
      if (!Number.isInteger(parsedMaxSeq) || parsedMaxSeq < 0) {
        return c.json({ code: 'INVALID_MAX_SEQ', error: '错误：快照序号上界格式无效' }, 400);
      }
      maxSeqParam = parsedMaxSeq;
    }

    const rawLimit = c.req.query('limit');
    let limit = 50;
    if (rawLimit !== undefined && rawLimit !== '') {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        return c.json({ code: 'INVALID_LIMIT', error: '错误：单页条数必须在 1 至 100 之间' }, 400);
      }
      limit = parsedLimit;
    }

    const effectiveMaxSeq =
      maxSeqParam !== null
        ? maxSeqParam
        : Number(
            (
              await c.env.DB.prepare(
                `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM submissions`,
              ).first<{ max_seq: number }>()
            )?.max_seq ?? 0,
          );

    // Step 1: Paginate `submissions` table ONLY (never LEFT JOIN submission_files + LIMIT)
    // Uses `instr(...) > 0` exclusively (never wildcard LIKE, avoiding D1 50-byte pattern limit)
    const fetchLimit = limit + 1;
    const subRes = await c.env.DB.prepare(
      `SELECT seq, receipt, previous_receipt, answers_json, status, submitted_at, deleted_at
       FROM submissions
       WHERE status = ?1
         AND (
           ?2 = ''
           OR instr(answers_json, ?2) > 0
           OR instr(receipt, ?2) > 0
           OR (previous_receipt IS NOT NULL AND instr(previous_receipt, ?2) > 0)
         )
         AND (?3 IS NULL OR seq < ?3)
         AND seq <= ?4
       ORDER BY seq DESC
       LIMIT ?5`,
    )
      .bind(rawStatus, q, cursor, effectiveMaxSeq, fetchLimit)
      .all<SubmissionDbRow>();

    const allFetched = subRes.results ?? [];
    const hasMore = allFetched.length > limit;
    const pageRows = hasMore ? allFetched.slice(0, limit) : allFetched;
    const nextCursor =
      hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1]!.seq : null;

    // Step 2: Hydrate attachments for this page in one constant-parameter `json_each(?1)` query
    const filesBySeq = new Map<number, SubmissionAttachmentItem[]>();
    if (pageRows.length > 0) {
      const seqsJson = JSON.stringify(pageRows.map((r) => r.seq));
      const attRes = await c.env.DB.prepare(
        `SELECT sf.submission_seq,
                sf.ordinal,
                f.file_id,
                f.field_id,
                f.original_name,
                f.mime_type,
                f.size_bytes
         FROM submission_files sf
         JOIN files f ON f.file_id = sf.file_id
         WHERE sf.submission_seq IN (SELECT value FROM json_each(?1))
         ORDER BY sf.submission_seq DESC, sf.ordinal ASC`,
      )
        .bind(seqsJson)
        .all<JoinedAttachmentDbRow>();

      for (const att of attRes.results ?? []) {
        let bucket = filesBySeq.get(att.submission_seq);
        if (!bucket) {
          bucket = [];
          filesBySeq.set(att.submission_seq, bucket);
        }
        bucket.push({
          fileId: att.file_id,
          fieldId: att.field_id,
          ordinal: att.ordinal,
          originalName: att.original_name,
          mimeType: att.mime_type,
          sizeBytes: att.size_bytes,
        });
      }
    }

    const items: AdminSubmissionRow[] = pageRows.map((row) => {
      let parsedAnswers: Record<string, unknown> = {};
      try {
        const obj = JSON.parse(row.answers_json);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedAnswers = obj as Record<string, unknown>;
        }
      } catch {
        parsedAnswers = {};
      }

      return {
        seq: row.seq,
        receipt: row.receipt,
        previousReceipt: row.previous_receipt,
        answers: parsedAnswers,
        files: filesBySeq.get(row.seq) ?? [],
        status: row.status,
        submittedAt: row.submitted_at,
        deletedAt: row.deleted_at,
      };
    });

    const response: AdminSubmissionsListResponse = {
      items,
      nextCursor,
      maxSeq: effectiveMaxSeq,
    };

    return c.json(response, 200);
  });

  router.post('/submissions/status', async (c) => {
    let rawJson: unknown;
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ code: 'INVALID_JSON', error: '错误：请求体必须为合法 JSON' }, 400);
    }

    const parsed = bulkStatusSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json(
        { code: 'INVALID_BULK_PAYLOAD', error: '错误：批量状态变更参数格式无效' },
        400,
      );
    }

    const { seqs, status } = parsed.data;
    const nowSec = Math.floor(Date.now() / 1000);

    // Constant 3 bind parameters via json_each(?3), completely immune to D1's 100-variable ceiling
    const updateRes = await c.env.DB.prepare(
      `UPDATE submissions
       SET status = ?1,
           deleted_at = CASE WHEN ?1 = 'deleted' THEN ?2 ELSE NULL END
       WHERE status <> ?1
         AND seq IN (SELECT value FROM json_each(?3) WHERE type = 'integer')`,
    )
      .bind(status, nowSec, JSON.stringify(seqs))
      .run();

    return c.json(
      {
        status,
        updatedCount: Number(updateRes.meta?.changes ?? 0),
      },
      200,
    );
  });

  router.get('/files/:fileId', async (c) => {
    const fileId = c.req.param('fileId').trim().toLowerCase();
    if (!UUID_V4_REGEX.test(fileId)) {
      return c.json({ code: 'INVALID_FILE_ID', error: '错误：附件标识格式无效' }, 400);
    }

    // Intentionally does NOT filter out Recycle Bin submissions so admin can verify deleted items
    const meta = await c.env.DB.prepare(
      `SELECT file_id, r2_key, original_name, mime_type, size_bytes
       FROM files
       WHERE file_id = ?1`,
    )
      .bind(fileId)
      .first<FileMetadataDbRow>();

    if (!meta) {
      return c.json({ code: 'FILE_NOT_FOUND', error: '错误：未找到指定附件记录' }, 404);
    }

    const r2Object = await c.env.FILES_BUCKET.get(meta.r2_key);
    if (!r2Object) {
      return c.json({ code: 'OBJECT_NOT_FOUND', error: '错误：存储桶中未找到对应附件文件' }, 404);
    }

    const isImage = meta.mime_type.startsWith('image/');
    const forceDownload = c.req.query('download') === '1' || !isImage;

    const headers = new Headers();
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set(
      'Content-Security-Policy',
      "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('Cache-Control', 'private, no-store');
    headers.set('Content-Length', String(r2Object.size ?? meta.size_bytes));

    const asciiName = buildAsciiFallbackFilename(meta.original_name);
    const encodedUtf8Name = encodeURIComponent(meta.original_name);

    if (forceDownload) {
      headers.set('Content-Type', 'application/octet-stream');
      headers.set(
        'Content-Disposition',
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
      );
    } else {
      headers.set('Content-Type', meta.mime_type);
      headers.set(
        'Content-Disposition',
        `inline; filename="${asciiName}"; filename*=UTF-8''${encodedUtf8Name}`,
      );
    }

    return new Response(r2Object.body, {
      status: 200,
      headers,
    });
  });

  router.post('/files/cleanup-orphans', async (c) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const cutoffSec = nowSec - ORPHAN_TTL_SECONDS;

    const candidatesRes = await c.env.DB.prepare(
      `SELECT file_id, r2_key, size_bytes
       FROM files
       WHERE uploaded_at < ?1
         AND NOT EXISTS (
           SELECT 1 FROM submission_files sf WHERE sf.file_id = files.file_id
         )
       ORDER BY uploaded_at ASC
       LIMIT 100`,
    )
      .bind(cutoffSec)
      .all<{ file_id: string; r2_key: string; size_bytes: number }>();

    const candidates = candidatesRes.results ?? [];
    if (candidates.length === 0) {
      return c.json({ deletedCount: 0, freedBytes: 0 }, 200);
    }

    const deletedIds: string[] = [];
    let freedBytes = 0;

    for (const item of candidates) {
      try {
        await c.env.FILES_BUCKET.delete(item.r2_key);
        deletedIds.push(item.file_id);
        freedBytes += Number(item.size_bytes ?? 0);
      } catch {
        // Keep D1 metadata row if R2 deletion failed so a subsequent cleanup can retry
      }
    }

    if (deletedIds.length > 0) {
      await c.env.DB.prepare(
        `DELETE FROM files WHERE file_id IN (SELECT value FROM json_each(?1))`,
      )
        .bind(JSON.stringify(deletedIds))
        .run();
    }

    return c.json(
      {
        deletedCount: deletedIds.length,
        freedBytes,
      },
      200,
    );
  });

  return router;
}
