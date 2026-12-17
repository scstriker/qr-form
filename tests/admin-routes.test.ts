import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FORM_TEMPLATE } from '../shared/template';
import type { AdminOverviewResponse, AdminSubmissionsListResponse } from '../shared/schema-types';
import { createApp } from '../worker/src/index';
import { clearJwksCache } from '../worker/src/middleware/access';
import { createTestHarness, type TestHarnessContext } from './helpers/mock-cf-env';

describe('Contract 3, 5 & 6: Admin Read-Only Routes, D1 json_each/instr, Security Headers & Orphan Cleanup', () => {
  let harness: TestHarnessContext;
  let adminJwt: string;
  const app = createApp();
  const slug = FORM_TEMPLATE.defaultSlug;

  beforeEach(async () => {
    clearJwksCache();
    harness = await createTestHarness();
    adminJwt = await harness.signAdminToken();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function uploadFile(bytes: Uint8Array, fileName: string) {
    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
          'X-Form-Slug': slug,
          'X-Field-Id': 'qualificationFiles',
          'X-File-Name': encodeURIComponent(fileName),
        },
        body: bytes,
      }),
      harness.env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as { fileId: string };
  }

  async function submitForm(companyName: string, fileIds: string[], previousReceipt?: string) {
    const res = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: {
            companyName,
            creditCode: '91110108551385082Q',
            enterpriseScale: '大型企业',
            establishedDate: '2012-03-15',
            productCategory: '科学测试分析仪器',
            applicationDomains: ['生物医药与医疗器械'],
            annualRevenueWan: 24600,
            batchCapacityUnits: 500,
            coreSpecSummary: '质谱分析仪技术指标说明',
          },
          files: fileIds.map((fileId) => ({ fileId, fieldId: 'qualificationFiles' })),
          previousReceipt,
        }),
      }),
      harness.env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as { seq: number; receipt: string };
  }

  it('supports 25+ Chinese character instr search and 150-item json_each bulk recycle-bin move & restore', async () => {
    const pdf = await uploadFile(new TextEncoder().encode('%PDF-1.7\nbatch-doc'), '资质.pdf');
    const longEnterpriseName = '北京中科远航精密光电计量测试装备科技发展股份有限公司';

    for (let i = 1; i <= 152; i++) {
      const name = i === 75 ? longEnterpriseName : `测试仪器仪表制造企业第${i}号有限公司`;
      await submitForm(name, [pdf.fileId]);
    }

    // 26-Chinese-char search (78 UTF-8 bytes > D1 50-byte LIKE limit) succeeds via instr!
    const searchRes = await app.fetch(
      new Request(
        `https://form.sensor-cloud.org/admin/api/v1/submissions?q=${encodeURIComponent(longEnterpriseName)}`,
        { headers: { 'Cf-Access-Jwt-Assertion': adminJwt } },
      ),
      harness.env,
    );
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as AdminSubmissionsListResponse;
    expect(searchData.items.length).toBe(1);
    expect(searchData.items[0]!.answers.companyName).toBe(longEnterpriseName);

    // Bulk move 150 seqs to Recycle Bin in a single json_each request (would crash D1 if using IN (?,?,...))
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

    const overviewAfterDel = (await (
      await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        harness.env,
      )
    ).json()) as AdminOverviewResponse;
    expect(overviewAfterDel.totalActive).toBe(2);
    expect(overviewAfterDel.totalDeleted).toBe(150);

    // Bulk restore all 150 seqs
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

  it('serves images inline with sandbox CSP & PDFs as attachment, including Recycle Bin submissions, and cleans 48h orphans safely', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\nreport-content');

    const imgFile = await uploadFile(pngBytes, '产品照片.png');
    const pdfFile = await uploadFile(pdfBytes, '检测报告.pdf');
    const orphanOld = await uploadFile(pdfBytes, '废弃草稿附件.pdf');
    const orphanRecent = await uploadFile(pdfBytes, '刚上传草稿附件.pdf');

    // Age orphanOld to 49 hours ago
    const fortyNineHoursAgo = Math.floor(Date.now() / 1000) - 49 * 3600;
    await harness.d1
      .prepare(`UPDATE files SET uploaded_at = ?1 WHERE file_id = ?2`)
      .bind(fortyNineHoursAgo, orphanOld.fileId)
      .run();

    // Also age imgFile to 70 hours ago, BUT bind it to submission A and resubmit B!
    await harness.d1
      .prepare(`UPDATE files SET uploaded_at = ?1 WHERE file_id = ?2`)
      .bind(fortyNineHoursAgo - 20 * 3600, imgFile.fileId)
      .run();

    const subA = await submitForm('首报企业有限公司', [imgFile.fileId]);
    const subB = await submitForm('首报企业有限公司（更正重报）', [imgFile.fileId, pdfFile.fileId], subA.receipt);

    // Move subA into Recycle Bin
    await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions/status', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ seqs: [subA.seq], status: 'deleted' }),
      }),
      harness.env,
    );

    // Verify subB still owns imgFile & pdfFile, and subA in Recycle Bin also still owns imgFile
    const activeList = (await (
      await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/submissions?status=active', {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        harness.env,
      )
    ).json()) as AdminSubmissionsListResponse;
    expect(activeList.items.length).toBe(1);
    expect(activeList.items[0]!.seq).toBe(subB.seq);
    expect(activeList.items[0]!.files.map((f) => f.fileId)).toEqual([imgFile.fileId, pdfFile.fileId]);

    // Move subB into Recycle Bin too, and verify admin can STILL inspect imgFile and pdfFile in Recycle Bin!
    await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions/status', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ seqs: [subB.seq], status: 'deleted' }),
      }),
      harness.env,
    );

    const imgRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${imgFile.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('Content-Type')).toBe('image/png');
    expect(imgRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(imgRes.headers.get('Content-Security-Policy')).toContain("sandbox; default-src 'none'");
    expect(imgRes.headers.get('Cache-Control')).toBe('private, no-store');

    const pdfRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${pdfFile.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(pdfRes.headers.get('Content-Disposition')).toContain('attachment;');

    // Run 48h orphan cleanup -> deletes ONLY orphanOld (sparing imgFile in Recycle Bin and orphanRecent < 48h)
    const cleanupRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/files/cleanup-orphans', {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': adminJwt,
          'Origin': 'https://form.sensor-cloud.org',
        },
      }),
      harness.env,
    );
    expect(cleanupRes.status).toBe(200);
    expect(((await cleanupRes.json()) as { deletedCount: number }).deletedCount).toBe(1);

    const orphanOldCheck = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${orphanOld.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(orphanOldCheck.status).toBe(404);

    const orphanRecentCheck = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${orphanRecent.fileId}`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(orphanRecentCheck.status).toBe(200);
  });
});
