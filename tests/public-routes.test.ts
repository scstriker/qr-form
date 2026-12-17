import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FORM_TEMPLATE } from '../shared/template';
import { createApp } from '../worker/src/index';
import { createTestHarness, type TestHarnessContext } from './helpers/mock-cf-env';

function buildValidAnswers(companyName = '北京远航精密计量仪器股份有限公司') {
  return {
    companyName,
    creditCode: '91110108551385082Q',
    enterpriseScale: '中型企业',
    establishedDate: '2016-05-20',
    productCategory: '智能检测装备',
    applicationDomains: ['智能制造', '半导体与电子信息'],
    annualRevenueWan: 8560.5,
    batchCapacityUnits: 1200,
    coreSpecSummary: '高精度光学干涉检测系统，准确度 0.01 级。',
  };
}

describe('Contract 1 & 2: Public Form Status, Streaming Upload & Atomic DB.batch Submit', () => {
  let harness: TestHarnessContext;
  const app = createApp();
  const slug = FORM_TEMPLATE.defaultSlug;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function uploadSamplePdf(name = '营业执照.pdf', fieldId = 'qualificationFiles') {
    const bytes = new TextEncoder().encode('%PDF-1.7\n%sample-itei-pdf-binary-payload');
    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
          'X-Form-Slug': slug,
          'X-Field-Id': fieldId,
          'X-File-Name': encodeURIComponent(name),
        },
        body: bytes,
      }),
      harness.env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as { fileId: string; fieldId: string; sizeBytes: number };
  }

  it('returns public form status and blocks all public file-reading endpoints (404)', async () => {
    const statusRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}`),
      harness.env,
    );
    expect(statusRes.status).toBe(200);
    const body = (await statusRes.json()) as { isOpen: boolean; slug: string };
    expect(body.isOpen).toBe(true);
    expect(body.slug).toBe(slug);

    const uploaded = await uploadSamplePdf();
    const readAttempt = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/files/${uploaded.fileId}`),
      harness.env,
    );
    expect(readAttempt.status).toBe(404);
  });

  it('handles idempotent retries (even after collection closes) with 200, and rejects same-key mutated body with 409', async () => {
    const uploaded = await uploadSamplePdf();
    const idemKey = crypto.randomUUID();
    const rawPayload = JSON.stringify({
      answers: buildValidAnswers(),
      files: [{ fileId: uploaded.fileId, fieldId: 'qualificationFiles' }],
    });

    const firstRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: rawPayload,
      }),
      harness.env,
    );
    expect(firstRes.status).toBe(201);
    const firstReceipt = (await firstRes.json()) as { receipt: string; seq: number };

    // Close collection in D1
    await harness.d1.prepare(`UPDATE collection_config SET is_open = 0 WHERE id = 1`).run();

    // Same key + same body after closure -> still 200 with original receipt!
    const retryRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: rawPayload,
      }),
      harness.env,
    );
    expect(retryRes.status).toBe(200);
    const retryReceipt = (await retryRes.json()) as { receipt: string; seq: number; idempotent: boolean };
    expect(retryReceipt.receipt).toBe(firstReceipt.receipt);
    expect(retryReceipt.seq).toBe(firstReceipt.seq);
    expect(retryReceipt.idempotent).toBe(true);

    // Same key + mutated body -> 409 Conflict
    const mutatedPayload = JSON.stringify({
      answers: buildValidAnswers('篡改后的企业全称'),
      files: [{ fileId: uploaded.fileId, fieldId: 'qualificationFiles' }],
    });
    const conflictRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: mutatedPayload,
      }),
      harness.env,
    );
    expect(conflictRes.status).toBe(409);

    // New key while closed -> 410 Gone
    const closedSubmitRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: rawPayload,
      }),
      harness.env,
    );
    expect(closedSubmitRes.status).toBe(410);

    // Upload while closed -> 410 Gone without writing to R2
    const r2CountBefore = harness.r2.store.size;
    const closedUploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': '12',
          'X-Form-Slug': slug,
          'X-Field-Id': 'qualificationFiles',
          'X-File-Name': 'late.pdf',
        },
        body: new TextEncoder().encode('%PDF-1.7\n123'),
      }),
      harness.env,
    );
    expect(closedUploadRes.status).toBe(410);
    expect(harness.r2.store.size).toBe(r2CountBefore);
  });

  it('atomically rolls back the entire DB.batch transaction when any fileId does not exist', async () => {
    const validFile = await uploadSamplePdf();
    const fakeFileId = crypto.randomUUID();

    const res = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildValidAnswers(),
          files: [
            { fileId: validFile.fileId, fieldId: 'qualificationFiles' },
            { fileId: fakeFileId, fieldId: 'qualificationFiles' },
          ],
        }),
      }),
      harness.env,
    );
    expect(res.status).toBe(422);

    const subCount = await harness.d1
      .prepare(`SELECT COUNT(*) AS cnt FROM submissions`)
      .first<{ cnt: number }>('cnt');
    const linkCount = await harness.d1
      .prepare(`SELECT COUNT(*) AS cnt FROM submission_files`)
      .first<{ cnt: number }>('cnt');
    expect(subCount).toBe(0);
    expect(linkCount).toBe(0);
  });
});
