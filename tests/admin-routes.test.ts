import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FORM_TEMPLATE,
  MEDICAL_TEMPLATE_VERSION,
  PROJECT_QUOTA_LIMIT_BYTES,
} from '../shared/template';
import type {
  AdminCollectionConfig,
  AdminOverviewResponse,
  AdminSubmissionsListResponse,
  PartSubmissionAnswers,
  TechnicalFields,
  WholeSubmissionAnswers,
} from '../shared/schema-types';
import workerDefault, { createApp, scheduled } from '../worker/src/index';
import { clearJwksCache } from '../worker/src/middleware/access';
import {
  ORPHAN_TTL_SECONDS,
  cleanupOrphanFiles,
  type CleanupOrphanFilesResult,
} from '../worker/src/routes/admin';
import type { AppExecutionContext, AppScheduledController } from '../worker/src/types';
import {
  createTestHarness,
  createUpgradedLegacyTestDatabase,
  type SqliteD1Database,
  type TestHarnessContext,
} from './helpers/mock-cf-env';

function buildSampleTechFields(label: string): TechnicalFields {
  return {
    techItem: `${label}-核心技术项`,
    indicator: '空间分辨率\n动态范围',
    intl: '德国西门子已备案型号 ARTIS icono：5lp/mm',
    domestic: '国内对标样机：3.5lp/mm',
    goal2030: '空间分辨率≥4.5lp/mm',
    goal2035: '空间分辨率≥5.5lp/mm',
    evidence: '注册检验报告详见附件压缩包',
  };
}

function buildWholeAnswers(
  enterprise: string,
  productName = '双C形臂血管造影X射线机',
): WholeSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise,
    contactName: '张工',
    phone: '13800138000',
    productName,
    productType: '短板产品',
    whole: buildSampleTechFields(enterprise),
    subforms: [
      {
        category: '关键零部件',
        ...buildSampleTechFields(`${enterprise}-平板探测器`),
      },
    ],
  };
}

function buildPartAnswers(
  enterprise: string,
  productName = 'DSA数字平板探测器',
): PartSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'part',
    enterprise,
    contactName: '李工',
    phone: '13900139000',
    productName,
    category: '关键零部件',
    supportingMachine: '血管造影X射线机（DSA）',
    part: buildSampleTechFields(enterprise),
  };
}

interface SeedFileOptions {
  fileId?: string;
  r2Key?: string;
  fieldId?: string;
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
  bytes?: Uint8Array;
  status?: 'uploading' | 'ready' | 'deleting';
  uploadedAt: number;
  expiresAt?: number | null;
  putInR2?: boolean;
}

describe('Batch 2-B: Admin 5GB Quota Metrics, Pre-Pagination Type Filter, 24h Atomic Orphan Cleanup & Cron', () => {
  let harness: TestHarnessContext;
  let adminJwt: string;
  const app = createApp();

  beforeEach(async () => {
    clearJwksCache();
    harness = await createTestHarness();
    adminJwt = await harness.signAdminToken();
  });

  afterEach(() => {
    vi.useRealTimers();
    harness.cleanup();
  });

  async function seedFile(
    opts: SeedFileOptions,
    targetD1: SqliteD1Database = harness.d1,
  ): Promise<{ fileId: string; r2Key: string; sizeBytes: number }> {
    const fileId = opts.fileId ?? crypto.randomUUID();
    const mimeType = opts.mimeType ?? 'application/zip';
    const ext =
      mimeType === 'application/pdf'
        ? 'pdf'
        : mimeType.startsWith('image/')
          ? 'png'
          : 'zip';
    const r2Key = opts.r2Key ?? `uploads/2026/12/${fileId}.${ext}`;
    const defaultBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const payloadBytes = opts.bytes ?? defaultBytes;
    const sizeBytes = opts.sizeBytes ?? payloadBytes.byteLength;
    const status = opts.status ?? 'ready';
    const putInR2 = opts.putInR2 ?? status !== 'uploading';

    if (putInR2) {
      await harness.r2.put(r2Key, payloadBytes, {
        httpMetadata: { contentType: mimeType },
      });
    }

    await targetD1
      .prepare(
        `INSERT INTO files (
           file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(
        fileId,
        r2Key,
        opts.fieldId ?? EVIDENCE_ZIP_FIELD_ID,
        opts.originalName ?? '证明材料.zip',
        mimeType,
        sizeBytes,
        status,
        opts.uploadedAt,
        opts.expiresAt ?? null,
      )
      .run();

    return { fileId, r2Key, sizeBytes };
  }

  async function seedSubmission(
    opts: {
      receipt?: string;
      previousReceipt?: string | null;
      answers: Record<string, unknown>;
      status?: 'active' | 'deleted';
      submittedAt: number;
      deletedAt?: number | null;
      fileIds?: string[];
    },
    targetD1: SqliteD1Database = harness.d1,
  ): Promise<{ seq: number; receipt: string }> {
    const receipt =
      opts.receipt ??
      `F261217-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
    const runRes = await targetD1
      .prepare(
        `INSERT INTO submissions (
           receipt, request_key, payload_hash, previous_receipt, answers_json, status, client_ua, submitted_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(
        receipt,
        crypto.randomUUID(),
        `hash-${receipt}`,
        opts.previousReceipt ?? null,
        JSON.stringify(opts.answers),
        opts.status ?? 'active',
        'Vitest/Batch2B',
        opts.submittedAt,
        opts.deletedAt ?? null,
      )
      .run();

    const seq = runRes.meta.last_row_id;
    const fileIds = opts.fileIds ?? [];
    for (let i = 0; i < fileIds.length; i += 1) {
      await targetD1
        .prepare(
          `INSERT INTO submission_files (submission_seq, file_id, ordinal)
           VALUES (?1, ?2, ?3)`,
        )
        .bind(seq, fileIds[i]!, i)
        .run();
    }

    return { seq, receipt };
  }

  it('1. computes 5 GB 4D quota metrics (quotaLimitBytes, usedBytes, reservedBytes, remainingBytes) and orphanCandidateCount in GET /overview', async () => {
    expect(ORPHAN_TTL_SECONDS).toBe(86_400);
    const nowSec = Math.floor(Date.now() / 1000);
    vi.useFakeTimers();
    vi.setSystemTime(nowSec * 1000);
    const beijingOffset = 8 * 3600;
    const beijingDayStartSec =
      Math.floor((nowSec + beijingOffset) / 86_400) * 86_400 - beijingOffset;

    // 1) Ready & bound file: 30,000,000 bytes (counts in usedBytes, NOT orphan)
    const boundReady = await seedFile({
      sizeBytes: 30_000_000,
      status: 'ready',
      uploadedAt: nowSec - 200_000,
    });
    // 2) Ready & unbound > 24h (86,401s): 20,000,000 bytes (counts in usedBytes AND orphanCandidateCount)
    await seedFile({
      sizeBytes: 20_000_000,
      status: 'ready',
      uploadedAt: nowSec - 86_401,
    });
    // 3) Ready & unbound exact 24h (86,400s): 10,000,000 bytes (counts in usedBytes, NOT orphan)
    await seedFile({
      sizeBytes: 10_000_000,
      status: 'ready',
      uploadedAt: nowSec - 86_400,
    });
    // 4) Uploading active reservation (expires_at > nowSec): 15,000,000 bytes (counts in reservedBytes, NOT orphan)
    await seedFile({
      sizeBytes: 15_000_000,
      status: 'uploading',
      uploadedAt: nowSec - 120,
      expiresAt: nowSec + 1680,
    });
    // 5) Uploading expired reservation (expires_at < nowSec): 12,000,000 bytes (counts in reservedBytes AND orphanCandidateCount)
    await seedFile({
      sizeBytes: 12_000_000,
      status: 'uploading',
      uploadedAt: nowSec - 3600,
      expiresAt: nowSec - 1,
    });
    // 6) Deleting pending retry: 8,000,000 bytes (counts in reservedBytes AND orphanCandidateCount)
    await seedFile({
      sizeBytes: 8_000_000,
      status: 'deleting',
      uploadedAt: nowSec - 90_000,
    });

    await seedSubmission({
      answers: buildWholeAnswers('北京联影高端医疗装备有限公司'),
      status: 'active',
      submittedAt: beijingDayStartSec + 60,
      fileIds: [boundReady.fileId],
    });
    await seedSubmission({
      answers: buildPartAnswers('苏州核心探测器技术有限公司'),
      status: 'active',
      submittedAt: beijingDayStartSec - 1,
    });
    await seedSubmission({
      answers: buildPartAnswers('已移入回收站企业'),
      status: 'deleted',
      submittedAt: beijingDayStartSec + 120,
      deletedAt: nowSec,
    });

    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(res.status).toBe(200);
    const overview = (await res.json()) as AdminOverviewResponse;

    const expectedUsed = 30_000_000 + 20_000_000 + 10_000_000; // 60_000_000
    const expectedReserved = 15_000_000 + 12_000_000 + 8_000_000; // 35_000_000
    const expectedTotal = expectedUsed + expectedReserved; // 95_000_000

    expect(overview.totalActive).toBe(2);
    expect(overview.todayActive).toBe(1);
    expect(overview.totalDeleted).toBe(1);
    expect(overview.quotaLimitBytes).toBe(PROJECT_QUOTA_LIMIT_BYTES);
    expect(overview.quotaLimitBytes).toBe(5_000_000_000);
    expect(overview.usedBytes).toBe(expectedUsed);
    expect(overview.reservedBytes).toBe(expectedReserved);
    expect(overview.totalFileBytes).toBe(expectedTotal);
    expect(overview.remainingBytes).toBe(5_000_000_000 - expectedTotal);
    expect(overview.orphanCandidateCount).toBe(3);
    expect(overview.pendingUploadCount).toBe(2);
    expect(overview.latestPendingUploadAt).toBe(nowSec - 86_400);
    expect(overview.config.slug).toBe(FORM_TEMPLATE.defaultSlug);

    // PATCH /config updates title/notice/isOpen/closesAt cleanly
    const patchRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/config', {
        method: 'PATCH',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({
          notice: '请上传单个 50MB 以内 ZIP 证明压缩包',
          isOpen: true,
        }),
      }),
      harness.env,
    );
    expect(patchRes.status).toBe(200);
    const updatedCfg = (await patchRes.json()) as AdminCollectionConfig;
    expect(updatedCfg.notice).toBe('请上传单个 50MB 以内 ZIP 证明压缩包');
  });

  it('purges only selected trash, preserves shared and unsubmitted files, and retries R2 failures', async () => {
    const now = Math.floor(Date.now() / 1000);
    const shared = await seedFile({ uploadedAt: now });
    const pending = await seedFile({ uploadedAt: now });
    const own = await seedFile({ uploadedAt: now });
    const flaky = await seedFile({ uploadedAt: now });
    const base = { answers: { enterprise: '测试' }, submittedAt: now };
    const active = await seedSubmission({ ...base, fileIds: [shared.fileId] });
    const trash = await seedSubmission({
      ...base, status: 'deleted', fileIds: [shared.fileId, own.fileId, flaky.fileId],
    });
    const other = await seedSubmission({ ...base, status: 'deleted' });
    const purge = (seqs: number[]) => app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions/purge', {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt, Origin: 'https://form.sensor-cloud.org' },
        body: JSON.stringify({ seqs }),
      }), harness.env,
    );
    expect((await purge([])).status).toBe(400);
    harness.r2.setFailOnDelete(key => key === flaky.r2Key);
    expect(await (await purge([trash.seq, active.seq])).json()).toEqual({ removedCount: 1, pendingFiles: 1 });
    expect(await harness.r2.get(own.r2Key)).toBeNull();
    expect(await harness.r2.get(flaky.r2Key)).toBeTruthy();
    harness.r2.setFailOnDelete(() => false);
    await cleanupOrphanFiles(harness.env, now);
    expect(await harness.r2.get(flaky.r2Key)).toBeNull();
    expect(await harness.r2.get(shared.r2Key)).toBeTruthy();
    expect(await harness.r2.get(pending.r2Key)).toBeTruthy();
    expect((await harness.d1.prepare('SELECT seq FROM submissions ORDER BY seq').all()).results)
      .toEqual([{ seq: active.seq }, { seq: other.seq }]);
    expect((await harness.d1.prepare('SELECT submission_seq FROM submission_files').all()).results)
      .toEqual([{ submission_seq: active.seq }]);
  });

  it('2. filters enterpriseType (whole / part / all) in SQL BEFORE cursor pagination without losing rows or leaking cross-branch/legacy items', async () => {
    const baseSec = 1797500000;

    // Interleave legacy flat submission, whole submissions, and part submissions
    await seedSubmission({
      answers: { companyName: '旧版演示历史企业A' },
      submittedAt: baseSec + 1,
    });
    const w1 = await seedSubmission({
      answers: buildWholeAnswers('整机企业1号'),
      submittedAt: baseSec + 2,
    });
    const p1 = await seedSubmission({
      answers: buildPartAnswers('零部件企业1号'),
      submittedAt: baseSec + 3,
    });
    const w2 = await seedSubmission({
      answers: buildWholeAnswers('整机企业2号'),
      submittedAt: baseSec + 4,
    });
    const p2 = await seedSubmission({
      answers: buildPartAnswers('零部件企业2号'),
      submittedAt: baseSec + 5,
    });
    await seedSubmission({
      answers: { companyName: '旧版演示历史企业B' },
      submittedAt: baseSec + 6,
    });
    const p3 = await seedSubmission({
      answers: buildPartAnswers('零部件企业3号'),
      submittedAt: baseSec + 7,
    });
    const w3 = await seedSubmission({
      answers: buildWholeAnswers('整机企业3号'),
      submittedAt: baseSec + 8,
    });
    const w4 = await seedSubmission({
      answers: buildWholeAnswers('整机企业4号'),
      submittedAt: baseSec + 9,
    });
    const p4 = await seedSubmission({
      answers: buildPartAnswers('零部件企业4号'),
      submittedAt: baseSec + 10,
    });
    const w5 = await seedSubmission({
      answers: buildWholeAnswers('整机企业5号'),
      submittedAt: baseSec + 11,
    });

    // Reject invalid enterpriseType with 400 INVALID_ENTERPRISE_TYPE
    const invalidRes = await app.fetch(
      new Request(
        'https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=invalid',
        { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
      ),
      harness.env,
    );
    expect(invalidRes.status).toBe(400);
    expect(((await invalidRes.json()) as { code: string }).code).toBe('INVALID_ENTERPRISE_TYPE');

    // Paginate enterpriseType=whole with limit=2 -> exact pages [w5, w4], [w3, w2], [w1]
    const collectedWholeSeqs: number[] = [];
    let cursor: number | null = null;
    let frozenMaxSeq: number | null = null;
    const wholePageSizes: number[] = [];

    while (true) {
      const params = new URLSearchParams({
        enterpriseType: 'whole',
        limit: '2',
      });
      if (cursor !== null) params.set('cursor', String(cursor));
      if (frozenMaxSeq !== null) params.set('maxSeq', String(frozenMaxSeq));

      const pageRes = await app.fetch(
        new Request(
          `https://form.sensor-cloud.org/admin/api/v1/submissions?${params.toString()}`,
          { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
        ),
        harness.env,
      );
      expect(pageRes.status).toBe(200);
      const pageData = (await pageRes.json()) as AdminSubmissionsListResponse;
      wholePageSizes.push(pageData.items.length);
      for (const item of pageData.items) {
        expect(item.answers.enterpriseType).toBe('whole');
        collectedWholeSeqs.push(item.seq);
      }
      if (frozenMaxSeq === null) {
        frozenMaxSeq = pageData.maxSeq;
      }
      if (pageData.nextCursor === null) {
        break;
      }
      cursor = pageData.nextCursor;
    }

    expect(wholePageSizes).toEqual([2, 2, 1]);
    expect(collectedWholeSeqs).toEqual([w5.seq, w4.seq, w3.seq, w2.seq, w1.seq]);

    // Paginate enterpriseType=part with limit=2 -> exact pages [p4, p3], [p2, p1] with null nextCursor on page 2
    const pPage1 = (await (
      await app.fetch(
        new Request(
          'https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=part&limit=2',
          { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
        ),
        harness.env,
      )
    ).json()) as AdminSubmissionsListResponse;
    expect(pPage1.items.map((r) => r.seq)).toEqual([p4.seq, p3.seq]);
    expect(pPage1.nextCursor).toBe(p3.seq);

    const pPage2 = (await (
      await app.fetch(
        new Request(
          `https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=part&limit=2&cursor=${pPage1.nextCursor}&maxSeq=${pPage1.maxSeq}`,
          { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
        ),
        harness.env,
      )
    ).json()) as AdminSubmissionsListResponse;
    expect(pPage2.items.map((r) => r.seq)).toEqual([p2.seq, p1.seq]);
    expect(pPage2.nextCursor).toBeNull();

    // enterpriseType=all & empty string both return all 11 rows (including 2 legacy rows)
    for (const allParam of ['all', '']) {
      const allRes = (await (
        await app.fetch(
          new Request(
            `https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=${allParam}&limit=50`,
            { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
          ),
          harness.env,
        )
      ).json()) as AdminSubmissionsListResponse;
      expect(allRes.items.length).toBe(11);
    }
  });

  it('3. preserves 25+ Chinese character instr search and 150-item json_each bulk recycle-bin move & restore', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const zipFile = await seedFile({
      originalName: '整机证明材料包.zip',
      mimeType: 'application/zip',
      uploadedAt: nowSec - 60,
    });

    const longEnterpriseName = '北京中科远航精密光电高端医疗影像装备科技发展股份有限公司';
    expect(Array.from(longEnterpriseName).length).toBeGreaterThanOrEqual(25);
    expect(new TextEncoder().encode(longEnterpriseName).byteLength).toBeGreaterThan(50);

    for (let i = 1; i <= 152; i += 1) {
      const name = i === 75 ? longEnterpriseName : `医疗装备申报企业第${i}号有限公司`;
      await seedSubmission({
        answers: i % 2 === 0 ? buildWholeAnswers(name) : buildPartAnswers(name),
        submittedAt: nowSec + i,
        fileIds: [zipFile.fileId],
      });
    }

    const searchRes = await app.fetch(
      new Request(
        `https://form.sensor-cloud.org/admin/api/v1/submissions?q=${encodeURIComponent(longEnterpriseName)}`,
        { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
      ),
      harness.env,
    );
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as AdminSubmissionsListResponse;
    expect(searchData.items).toHaveLength(1);
    expect(searchData.items[0]!.answers.enterprise).toBe(longEnterpriseName);
    expect(searchData.items[0]!.files).toHaveLength(1);
    expect(searchData.items[0]!.files[0]!.fileId).toBe(zipFile.fileId);

    const seqs150 = Array.from({ length: 150 }, (_, idx) => idx + 1);
    const delRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions/status', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ seqs: seqs150, status: 'deleted' }),
      }),
      harness.env,
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { updatedCount: number }).updatedCount).toBe(150);

    const restoreRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions/status', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ seqs: seqs150, status: 'active' }),
      }),
      harness.env,
    );
    expect(restoreRes.status).toBe(200);
    expect(((await restoreRes.json()) as { updatedCount: number }).updatedCount).toBe(150);
  });

  it('4. enforces status=ready on GET /files/:fileId (blocking uploading/deleting with 404) while allowing Recycle Bin ZIP/image downloads with strict security headers', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

    const readyZip = await seedFile({
      originalName: '双C血管机检验与注册证材料.zip',
      mimeType: 'application/zip',
      bytes: zipBytes,
      status: 'ready',
      uploadedAt: nowSec - 100,
    });
    const readyPng = await seedFile({
      originalName: '历史图片附件.png',
      mimeType: 'image/png',
      bytes: pngBytes,
      status: 'ready',
      uploadedAt: nowSec - 100,
    });
    const unverifiedUploading = await seedFile({
      originalName: '未完成校验上传.zip',
      mimeType: 'application/zip',
      bytes: zipBytes,
      status: 'uploading',
      uploadedAt: nowSec - 10,
      expiresAt: nowSec + 1800,
      putInR2: true,
    });
    const pendingDeleting = await seedFile({
      originalName: '清理中暂存包.zip',
      mimeType: 'application/zip',
      bytes: zipBytes,
      status: 'deleting',
      uploadedAt: nowSec - 100_000,
      putInR2: true,
    });

    // Move submission owning readyZip & readyPng into Recycle Bin
    await seedSubmission({
      answers: buildWholeAnswers('回收站附件可核验企业'),
      status: 'deleted',
      submittedAt: nowSec - 50,
      deletedAt: nowSec - 10,
      fileIds: [readyZip.fileId, readyPng.fileId],
    });

    // 1) Unverified 'uploading' and 'deleting' objects MUST return 404
    const uploadingRes = await app.fetch(
      new Request(
        `https://form.sensor-cloud.org/admin/api/v1/files/${unverifiedUploading.fileId}`,
        { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
      ),
      harness.env,
    );
    expect(uploadingRes.status).toBe(404);

    const deletingRes = await app.fetch(
      new Request(
        `https://form.sensor-cloud.org/admin/api/v1/files/${pendingDeleting.fileId}`,
        { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
      ),
      harness.env,
    );
    expect(deletingRes.status).toBe(404);

    // 2) Recycle Bin ready ZIP attachment MUST return 200 forced attachment + nosniff + sandbox CSP
    const zipRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${readyZip.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get('Content-Type')).toBe('application/octet-stream');
    const zipDisposition = zipRes.headers.get('Content-Disposition') ?? '';
    expect(zipDisposition.startsWith('attachment;')).toBe(true);
    expect(zipDisposition).toContain(
      `filename*=UTF-8''${encodeURIComponent('双C血管机检验与注册证材料.zip')}`,
    );
    expect(zipRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(zipRes.headers.get('Content-Security-Policy')).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(zipRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await zipRes.arrayBuffer())).toEqual(zipBytes);

    // 3) Recycle Bin ready PNG previews inline without ?download=1
    const pngRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${readyPng.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('Content-Type')).toBe('image/png');
    expect((pngRes.headers.get('Content-Disposition') ?? '').startsWith('inline;')).toBe(true);
  });

  it('5. enforces 24h (86,400s) exact boundary cleanup, spares bound/recycle-bin files, reclaims expired uploading, handles R2 delete failure + Cron scheduled() retry, and protects submit races', async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    // A) Bound to active submission (72h old) -> SPARED
    const activeBound = await seedFile({
      originalName: 'active-bound.zip',
      sizeBytes: 5_000_000,
      status: 'ready',
      uploadedAt: nowSec - 3 * 86_400,
    });
    await seedSubmission({
      answers: buildWholeAnswers('有效绑定企业'),
      status: 'active',
      submittedAt: nowSec - 3 * 86_400 + 10,
      fileIds: [activeBound.fileId],
    });

    // B) Bound to Recycle Bin deleted submission (72h old) -> SPARED
    const recycleBound = await seedFile({
      originalName: 'recycle-bound.zip',
      sizeBytes: 6_000_000,
      status: 'ready',
      uploadedAt: nowSec - 3 * 86_400,
    });
    await seedSubmission({
      answers: buildPartAnswers('回收站绑定企业'),
      status: 'deleted',
      submittedAt: nowSec - 3 * 86_400 + 20,
      deletedAt: nowSec - 86_400,
      fileIds: [recycleBound.fileId],
    });

    // C) Unbound ready at EXACT 24h boundary (nowSec - 86_400) -> SPARED
    const exact24hUnbound = await seedFile({
      originalName: 'exact-24h.zip',
      sizeBytes: 4_000_000,
      status: 'ready',
      uploadedAt: nowSec - 86_400,
    });

    // D) Unbound ready at 24h + 1s (nowSec - 86_401) -> CLEANED
    const over24hOrphan = await seedFile({
      originalName: 'over-24h-orphan.zip',
      sizeBytes: 7_000_000,
      status: 'ready',
      uploadedAt: nowSec - 86_401,
    });

    // E) Uploading reservation still in future (expires_at > nowSec) -> SPARED
    const activeUploading = await seedFile({
      originalName: 'uploading-active.zip',
      sizeBytes: 3_000_000,
      status: 'uploading',
      uploadedAt: nowSec - 900,
      expiresAt: nowSec + 600,
    });

    // F) Uploading reservation expired (expires_at < nowSec) -> CLEANED
    const expiredUploading = await seedFile({
      originalName: 'uploading-expired.zip',
      sizeBytes: 9_000_000,
      status: 'uploading',
      uploadedAt: nowSec - 3600,
      expiresAt: nowSec - 10,
    });

    // G) Stale orphan whose R2 deletion fails on first attempt -> transitions to 'deleting', stays in D1, retried by scheduled()
    const flakyR2Orphan = await seedFile({
      originalName: 'flaky-r2-orphan.zip',
      sizeBytes: 11_000_000,
      status: 'ready',
      uploadedAt: nowSec - 90_000,
    });

    // Pin clock to exact `nowSec` so HTTP route & scheduled() evaluate exact 86,400s boundary deterministically
    vi.useFakeTimers();
    vi.setSystemTime(nowSec * 1000);

    // Inject R2 failure ONLY on flakyR2Orphan.r2Key and invoke manual HTTP POST /files/cleanup-orphans
    harness.r2.setFailOnDelete((key) => key === flakyR2Orphan.r2Key);

    const manualCleanupRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/files/cleanup-orphans', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          Origin: 'https://form.sensor-cloud.org',
        },
      }),
      harness.env,
    );
    expect(manualCleanupRes.status).toBe(200);
    const firstRun = (await manualCleanupRes.json()) as CleanupOrphanFilesResult;
    expect(firstRun).toEqual({
      deletedCount: 2, // over24hOrphan (7MB) + expiredUploading (9MB)
      freedBytes: 16_000_000,
      failedCount: 1, // flakyR2Orphan
    });

    // Verify flakyR2Orphan is now locked in status='deleting' and occupies reservedBytes in GET /overview!
    const overviewAfterFail = (await (
      await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        harness.env,
      )
    ).json()) as AdminOverviewResponse;
    expect(overviewAfterFail.usedBytes).toBe(5_000_000 + 6_000_000 + 4_000_000); // 15MB
    expect(overviewAfterFail.reservedBytes).toBe(3_000_000 + 11_000_000); // 14MB (activeUploading + flakyR2Orphan)
    expect(overviewAfterFail.orphanCandidateCount).toBe(1);

    expect(harness.r2.store.has(flakyR2Orphan.r2Key)).toBe(true);
    expect(harness.r2.store.has(over24hOrphan.r2Key)).toBe(false);
    expect(harness.r2.store.has(activeBound.r2Key)).toBe(true);
    expect(harness.r2.store.has(recycleBound.r2Key)).toBe(true);
    expect(harness.r2.store.has(exact24hUnbound.r2Key)).toBe(true);

    // Clear R2 fault and run Worker Cron scheduled() handler -> retries 'deleting' row and releases 11MB!
    harness.r2.setFailOnDelete(false);
    const pendingTasks: Promise<unknown>[] = [];
    const mockController: AppScheduledController = {
      scheduledTime: nowSec * 1000,
      cron: '0 * * * *',
      noRetry() {},
    };
    const mockCtx: AppExecutionContext = {
      waitUntil(promise: Promise<unknown>) {
        pendingTasks.push(promise);
      },
      passThroughOnException() {},
    };

    await workerDefault.scheduled(mockController, harness.env, mockCtx);
    expect(pendingTasks.length).toBe(1);
    await Promise.all(pendingTasks);

    const overviewAfterCron = (await (
      await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        harness.env,
      )
    ).json()) as AdminOverviewResponse;
    expect(overviewAfterCron.reservedBytes).toBe(3_000_000); // flakyR2Orphan 11MB freed!
    expect(overviewAfterCron.orphanCandidateCount).toBe(0);
    expect(harness.r2.store.has(flakyR2Orphan.r2Key)).toBe(false);
    expect(typeof scheduled).toBe('function');

    const remainingFiles = await harness.d1
      .prepare(`SELECT file_id FROM files ORDER BY file_id ASC`)
      .all<{ file_id: string }>();
    expect(remainingFiles.results.map((r) => r.file_id).sort()).toEqual(
      [
        activeBound.fileId,
        recycleBound.fileId,
        exact24hUnbound.fileId,
        activeUploading.fileId,
      ].sort(),
    );

    // H) Atomic submit-vs-cleanup race protection test:
    // Simulate a >24h ready file selected in Step 1, then concurrently bound to submission_files right before Step 2 UPDATE
    const racedFile = await seedFile({
      originalName: 'just-submitted-in-race.zip',
      sizeBytes: 2_000_000,
      status: 'ready',
      uploadedAt: nowSec - 95_000,
    });
    const origPrepare = harness.d1.prepare.bind(harness.d1);
    let injectedRaceSubmission = false;
    harness.d1.prepare = ((sql: string) => {
      if (!injectedRaceSubmission && /UPDATE\s+files\s+SET\s+status\s*=\s*'deleting'/i.test(sql)) {
        injectedRaceSubmission = true;
        harness.d1.sqlite
          .prepare(
            `INSERT INTO submissions (receipt, request_key, payload_hash, answers_json, status, submitted_at)
             VALUES ('F261217-RACED00001', 'req-raced-1', 'hash-raced-1', '{}', 'active', ?)`,
          )
          .run(nowSec);
        const racedSeq = (
          harness.d1.sqlite
            .prepare(`SELECT seq FROM submissions WHERE request_key = 'req-raced-1'`)
            .get() as { seq: number }
        ).seq;
        harness.d1.sqlite
          .prepare(
            `INSERT INTO submission_files (submission_seq, file_id, ordinal) VALUES (?, ?, 0)`,
          )
          .run(racedSeq, racedFile.fileId);
      }
      return origPrepare(sql);
    }) as typeof harness.d1.prepare;

    const racedCleanup = await cleanupOrphanFiles(harness.env, nowSec);
    harness.d1.prepare = origPrepare;

    expect(injectedRaceSubmission).toBe(true);
    expect(racedCleanup).toEqual({ deletedCount: 0, freedBytes: 0, failedCount: 0 });
    const racedRow = await harness.d1
      .prepare(`SELECT status FROM files WHERE file_id = ?1`)
      .bind(racedFile.fileId)
      .first<{ status: string }>();
    expect(racedRow?.status).toBe('ready');
    expect(harness.r2.store.has(racedFile.r2Key)).toBe(true);
  });

  it('6. verifies upgraded legacy database compatibility (createUpgradedLegacyTestDatabase) and strict pure-JSON wrangler.jsonc cron configuration', async () => {
    // 1) Verify wrangler.jsonc is strict pure JSON with preserved database_id and hourly cron trigger
    const wranglerRaw = fs.readFileSync(
      path.resolve(process.cwd(), 'wrangler.jsonc'),
      'utf8',
    );
    const wranglerParsed = JSON.parse(wranglerRaw) as {
      d1_databases?: Array<{ binding: string; database_id: string }>;
      triggers?: { crons?: string[] };
    };
    expect(wranglerParsed.d1_databases?.[0]?.database_id).toBe(
      '651f7582-27c4-45c2-b91d-02a9d9f5c6c8',
    );
    expect(wranglerParsed.triggers).toEqual({ crons: ['0 * * * *'] });

    // 2) Verify upgraded legacy v2.1 database works seamlessly with all upgraded admin endpoints
    const legacyPdfId = '11111111-1111-4111-8111-111111111111';
    const legacyPdfBytes = new TextEncoder().encode('%PDF-1.7\nlegacy-reg-cert');
    const upgradedDb = createUpgradedLegacyTestDatabase((legacyDb) => {
      legacyDb.sqlite
        .prepare(
          `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          legacyPdfId,
          `uploads/2026/12/${legacyPdfId}.pdf`,
          'qualificationFiles',
          '历史医疗器械注册证.pdf',
          'application/pdf',
          legacyPdfBytes.byteLength,
          1_797_400_000,
        );
      legacyDb.sqlite
        .prepare(
          `INSERT INTO submissions (seq, receipt, request_key, payload_hash, previous_receipt, answers_json, status, submitted_at)
           VALUES (1, 'F261216-LEGACY0001', 'req-leg-1', 'hash-leg-1', NULL, ?, 'active', 1797400100)`,
        )
        .run(JSON.stringify({ companyName: '历史存量申报企业' }));
      legacyDb.sqlite
        .prepare(
          `INSERT INTO submission_files (submission_seq, file_id, ordinal) VALUES (1, ?, 0)`,
        )
        .run(legacyPdfId);
    });

    try {
      await harness.r2.put(`uploads/2026/12/${legacyPdfId}.pdf`, legacyPdfBytes);
      const upgradedEnv = { ...harness.env, DB: upgradedDb };

      const newZip = await seedFile(
        {
          originalName: '整机证明压缩包_35MB.zip',
          mimeType: 'application/zip',
          sizeBytes: 35_000_000,
          status: 'ready',
          uploadedAt: 1_797_500_000,
        },
        upgradedDb,
      );
      await seedSubmission(
        {
          answers: buildWholeAnswers('升级后新报整机企业'),
          submittedAt: 1_797_500_010,
          fileIds: [newZip.fileId],
        },
        upgradedDb,
      );

      const overview = (await (
        await app.fetch(
          new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
            headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
          }),
          upgradedEnv,
        )
      ).json()) as AdminOverviewResponse;
      expect(overview.totalActive).toBe(2);
      expect(overview.usedBytes).toBe(legacyPdfBytes.byteLength + 35_000_000);
      expect(overview.reservedBytes).toBe(0);
      expect(overview.config.title).toBe('高端医疗装备征集与需求调研');

      const allList = (await (
        await app.fetch(
          new Request(
            'https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=all',
            { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
          ),
          upgradedEnv,
        )
      ).json()) as AdminSubmissionsListResponse;
      expect(allList.items.length).toBe(2);

      const wholeOnlyList = (await (
        await app.fetch(
          new Request(
            'https://form.sensor-cloud.org/admin/api/v1/submissions?enterpriseType=whole',
            { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
          ),
          upgradedEnv,
        )
      ).json()) as AdminSubmissionsListResponse;
      expect(wholeOnlyList.items.length).toBe(1);
      expect(wholeOnlyList.items[0]!.answers.enterprise).toBe('升级后新报整机企业');

      const legacyFileRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${legacyPdfId}`, {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        upgradedEnv,
      );
      expect(legacyFileRes.status).toBe(200);
      expect(legacyFileRes.headers.get('Content-Disposition')).toContain('attachment;');
    } finally {
      upgradedDb.close();
    }
  });

  it('keeps admin download available for a historically bound ZIP larger than the new 10 MB upload limit', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const historicalBytes = new Uint8Array(12_000_000);
    historicalBytes[0] = 0x50;
    historicalBytes[1] = 0x4b;
    historicalBytes[2] = 0x03;
    historicalBytes[3] = 0x04;
    const historical = await seedFile({
      originalName: '历史大于10MB证明材料.zip',
      mimeType: 'application/zip',
      bytes: historicalBytes,
      sizeBytes: historicalBytes.byteLength,
      status: 'ready',
      uploadedAt: nowSec - 1000,
    });
    await seedSubmission({
      answers: buildWholeAnswers('历史大附件企业'),
      submittedAt: nowSec - 100,
      fileIds: [historical.fileId],
    });

    const downloadRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${historical.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('Content-Disposition') ?? '').toContain('attachment;');
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
    expect(downloaded.byteLength).toBe(12_000_000);
  });
});
