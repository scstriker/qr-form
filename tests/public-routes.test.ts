import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  MedicalCategory,
  PartSubmissionAnswers,
  PublicFormStatusResponse,
  SubmitReceiptResponse,
  TechnicalFields,
  UploadedFileRef,
  WholeSubformItem,
  WholeSubmissionAnswers,
} from '../shared/schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FORM_TEMPLATE,
  MAX_SUBMIT_PAYLOAD_BYTES,
  MAX_ZIP_UPLOAD_BYTES,
  MEDICAL_TEMPLATE_VERSION,
  PROJECT_QUOTA_LIMIT_BYTES,
} from '../shared/template';
import { createApp } from '../worker/src/index';
import { createTestHarness, type TestHarnessContext } from './helpers/mock-cf-env';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, chunk: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.byteLength; i++) {
    c = (CRC32_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Generates an exact `totalArchiveBytes` valid single-entry STORED ZIP stream on the fly
 * using a shared 64 KiB zero chunk (< 100 KiB memory footprint even for 40~50 MB streams).
 */
function createExactSizeStreamingZip(totalArchiveBytes: number): ReadableStream<Uint8Array> {
  const fileNameBytes = new TextEncoder().encode('payload.bin'); // 11 bytes
  const lfhSize = 30 + fileNameBytes.byteLength; // 41 bytes
  const cdhSize = 46 + fileNameBytes.byteLength; // 57 bytes
  const eocdSize = 22;
  const overhead = lfhSize + cdhSize + eocdSize; // 120 bytes
  if (totalArchiveBytes < overhead) {
    throw new RangeError(`totalArchiveBytes (${totalArchiveBytes}) must be >= ${overhead}`);
  }

  const payloadLength = totalArchiveBytes - overhead;
  const sharedZeroBlock = new Uint8Array(65_536);

  let crc = 0;
  let remForCrc = payloadLength;
  while (remForCrc > 0) {
    const step = Math.min(remForCrc, sharedZeroBlock.byteLength);
    crc = updateCrc32(
      crc,
      step === sharedZeroBlock.byteLength
        ? sharedZeroBlock
        : sharedZeroBlock.subarray(0, step),
    );
    remForCrc -= step;
  }

  const lfh = new Uint8Array(lfhSize);
  const lfhView = new DataView(lfh.buffer);
  lfhView.setUint32(0, 0x04034b50, true);
  lfhView.setUint16(4, 20, true);
  lfhView.setUint16(6, 0, true);
  lfhView.setUint16(8, 0, true);
  lfhView.setUint16(10, 0, true);
  lfhView.setUint16(12, 0x5991, true);
  lfhView.setUint32(14, crc, true);
  lfhView.setUint32(18, payloadLength, true);
  lfhView.setUint32(22, payloadLength, true);
  lfhView.setUint16(26, fileNameBytes.byteLength, true);
  lfhView.setUint16(28, 0, true);
  lfh.set(fileNameBytes, 30);

  const trailer = new Uint8Array(cdhSize + eocdSize);
  const trailerView = new DataView(trailer.buffer);
  trailerView.setUint32(0, 0x02014b50, true);
  trailerView.setUint16(4, 20, true);
  trailerView.setUint16(6, 20, true);
  trailerView.setUint16(8, 0, true);
  trailerView.setUint16(10, 0, true);
  trailerView.setUint16(12, 0, true);
  trailerView.setUint16(14, 0x5991, true);
  trailerView.setUint32(16, crc, true);
  trailerView.setUint32(20, payloadLength, true);
  trailerView.setUint32(24, payloadLength, true);
  trailerView.setUint16(28, fileNameBytes.byteLength, true);
  trailerView.setUint16(30, 0, true);
  trailerView.setUint16(32, 0, true);
  trailerView.setUint16(34, 0, true);
  trailerView.setUint16(36, 0, true);
  trailerView.setUint32(38, 0, true);
  trailerView.setUint32(42, 0, true);
  trailer.set(fileNameBytes, 46);

  const cdOffset = lfhSize + payloadLength;
  const eocdOffset = cdhSize;
  trailerView.setUint32(eocdOffset + 0, 0x06054b50, true);
  trailerView.setUint16(eocdOffset + 4, 0, true);
  trailerView.setUint16(eocdOffset + 6, 0, true);
  trailerView.setUint16(eocdOffset + 8, 1, true);
  trailerView.setUint16(eocdOffset + 10, 1, true);
  trailerView.setUint32(eocdOffset + 12, cdhSize, true);
  trailerView.setUint32(eocdOffset + 16, cdOffset, true);
  trailerView.setUint16(eocdOffset + 20, 0, true);

  let phase: 'lfh' | 'payload' | 'trailer' | 'done' = 'lfh';
  let remainingPayload = payloadLength;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (phase === 'lfh') {
        phase = 'payload';
        controller.enqueue(lfh);
        return;
      }
      if (phase === 'payload') {
        if (remainingPayload > 0) {
          const n = Math.min(remainingPayload, sharedZeroBlock.byteLength);
          remainingPayload -= n;
          controller.enqueue(
            n === sharedZeroBlock.byteLength
              ? sharedZeroBlock
              : sharedZeroBlock.subarray(0, n),
          );
          return;
        }
        phase = 'trailer';
      }
      if (phase === 'trailer') {
        phase = 'done';
        controller.enqueue(trailer);
        controller.close();
      }
    },
  });
}

function makeSampleZipBytes(): Uint8Array {
  return zipSync({
    '注册证与检测报告/医疗器械注册证.pdf': new TextEncoder().encode(
      '%PDF-1.7\n1 0 obj\n<< /Title (NMPA Registration Certificate) >>\nendobj\n%%EOF\n',
    ),
    '临床对标截图/分辨率实测图.png': new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]),
  });
}

function makeEmpty22ByteZip(): Uint8Array {
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  return eocd;
}

function buildTechnicalBlock(labelPrefix: string, multilinePadding = ''): TechnicalFields {
  return {
    techItem: `${labelPrefix}核心技术单元`,
    indicator: `空间分辨率\n动态范围\n图像采集帧率${multilinePadding}`,
    intl: `德国西门子医疗 ARTIS icono biplane（已备案型号）：\n空间分辨率 5.0 lp/mm\n动态范围 16 bit\n采集帧率 30 fps${multilinePadding}`,
    domestic: `上海联影医疗 uAngio 960：\n空间分辨率 3.25 lp/mm\n动态范围 16 bit\n采集帧率 30 fps${multilinePadding}`,
    goal2030: `空间分辨率 ≥ 4.5 lp/mm\n动态范围 ≥ 16 bit\n采集帧率 ≥ 30 fps${multilinePadding}`,
    goal2035: `空间分辨率 ≥ 5.2 lp/mm\n动态范围 ≥ 18 bit\n采集帧率 ≥ 60 fps${multilinePadding}`,
    evidence: `国家药监局医疗器械注册备案号：国械注准20263060001${multilinePadding}`,
  };
}

function buildWholeAnswers(options?: {
  enterprise?: string;
  productName?: string;
  subforms?: WholeSubformItem[];
}): WholeSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise: options?.enterprise ?? '上海联影医疗科技股份有限公司',
    contactName: '张工',
    phone: '13800138000',
    productName: options?.productName ?? '双C形臂血管造影X射线机（DSA）',
    productType: '短板产品',
    whole: buildTechnicalBlock('双C形臂DSA整机'),
    subforms: options?.subforms ?? [],
  };
}

function buildPartAnswers(options?: {
  enterprise?: string;
  productName?: string;
  category?: MedicalCategory;
  supportingMachine?: string;
}): PartSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'part',
    enterprise: options?.enterprise ?? '上海联影医疗科技股份有限公司',
    contactName: '张工',
    phone: '13800138000',
    productName: options?.productName ?? 'DSA高帧率数字平板探测器',
    category: options?.category ?? '关键零部件',
    supportingMachine:
      options?.supportingMachine ?? '双C形臂血管造影X射线机（DSA）及高端移动C臂',
    part: buildTechnicalBlock('平板探测器部件'),
  };
}

describe('Batch 2-A: Public Form Quota Status, Atomic 5GB ZIP Reservation & Ready-Only Submit', () => {
  let harness: TestHarnessContext;
  const app = createApp();
  const slug = FORM_TEMPLATE.defaultSlug;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function getAccountedBytes(): Promise<number> {
    const val = await harness.d1
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS accounted_bytes FROM files')
      .first<number>('accounted_bytes');
    return Number(val ?? 0);
  }

  async function uploadZipBytes(
    bytes: Uint8Array,
    options?: {
      fileName?: string;
      fieldId?: string;
      slugOverride?: string;
      contentType?: string;
      contentEncoding?: string;
      contentLengthOverride?: string | null;
    },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': options?.contentType ?? 'application/octet-stream',
      'X-Form-Slug': options?.slugOverride ?? slug,
      'X-Field-Id': options?.fieldId ?? EVIDENCE_ZIP_FIELD_ID,
    };
    if (options?.fileName !== '') {
      headers['X-File-Name'] = encodeURIComponent(options?.fileName ?? '证明材料汇编.zip');
    }
    if (options?.contentLengthOverride !== null) {
      headers['Content-Length'] =
        options?.contentLengthOverride ?? String(bytes.byteLength);
    }
    if (options?.contentEncoding) {
      headers['Content-Encoding'] = options.contentEncoding;
    }

    return app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers,
        body: bytes,
      }),
      harness.env,
    );
  }

  function seedAccountedQuotaBytes(totalBytes: number): void {
    const insertStmt = harness.d1.sqlite.prepare(
      `INSERT INTO files (
         file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at
       ) VALUES (?, ?, ?, ?, 'application/zip', ?, 'ready', 1765900000, NULL)`,
    );
    const seedTx = harness.d1.sqlite.transaction((target: number) => {
      let remaining = target;
      let idx = 0;
      while (remaining > 0) {
        const chunk = Math.min(remaining, MAX_ZIP_UPLOAD_BYTES);
        idx += 1;
        const id = `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`;
        insertStmt.run(
          id,
          `uploads/2026-12/${id}.zip`,
          EVIDENCE_ZIP_FIELD_ID,
          `seed-${idx}.zip`,
          chunk,
        );
        remaining -= chunk;
      }
    });
    seedTx(totalBytes);
  }

  it('GET /api/v1/form/:slug returns quota status (counting expired uploading & deleting rows) and exposes 0 file-reading routes', async () => {
    const initialRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}`),
      harness.env,
    );
    expect(initialRes.status).toBe(200);
    expect(initialRes.headers.get('Cache-Control')).toBe('no-store');
    const initialBody = (await initialRes.json()) as PublicFormStatusResponse;
    expect(initialBody.slug).toBe(slug);
    expect(initialBody.template.version).toBe('2026.12-medequip-v1');
    expect(initialBody.isOpen).toBe(true);
    expect(initialBody.quota).toEqual({
      quotaLimitBytes: PROJECT_QUOTA_LIMIT_BYTES,
      remainingBytes: PROJECT_QUOTA_LIMIT_BYTES,
      canUpload: true,
    });

    // Wrong slug -> 404
    const wrongSlugRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/form/unknown-slug'),
      harness.env,
    );
    expect(wrongSlugRes.status).toBe(404);

    // Insert 1 ready file + 1 expired uploading file (expires_at < nowSec) + 1 deleting file
    const pastExpiresAt = Math.floor(Date.now() / 1000) - 3600;
    harness.d1.sqlite
      .prepare(
        `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at)
         VALUES
           ('10000000-0000-4000-8000-000000000001', 'uploads/2026-12/1.zip', 'evidenceZip', 'a.zip', 'application/zip', 1000000, 'ready', 1765900000, NULL),
           ('10000000-0000-4000-8000-000000000002', 'uploads/2026-12/2.zip', 'evidenceZip', 'b.zip', 'application/zip', 2500000, 'uploading', 1765900000, ?),
           ('10000000-0000-4000-8000-000000000003', 'uploads/2026-12/3.zip', 'evidenceZip', 'c.zip', 'application/zip', 1500000, 'deleting', 1765900000, NULL)`,
      )
      .run(pastExpiresAt);

    const afterSeedRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}`),
      harness.env,
    );
    expect(afterSeedRes.status).toBe(200);
    const afterSeedBody = (await afterSeedRes.json()) as PublicFormStatusResponse;
    expect(afterSeedBody.quota).toEqual({
      quotaLimitBytes: PROJECT_QUOTA_LIMIT_BYTES,
      remainingBytes: PROJECT_QUOTA_LIMIT_BYTES - 5_000_000,
      canUpload: true,
    });

    // Strictly ZERO public file-reading endpoints
    for (const path of [
      '/api/v1/files',
      '/api/v1/files/10000000-0000-4000-8000-000000000001',
      '/api/v1/files/10000000-0000-4000-8000-000000000001/download',
    ]) {
      const getProbe = await app.fetch(
        new Request(`https://form.sensor-cloud.org${path}`, { method: 'GET' }),
        harness.env,
      );
      expect(getProbe.status).toBe(404);
    }
  });

  it('Scenario 1: allows the same enterprise to submit whole+2 same-category subforms+ZIP, whole without subforms/ZIP, and independent part with sequentially increasing seq', async () => {
    const zipBytes = makeSampleZipBytes();
    const uploadRes = await uploadZipBytes(zipBytes, {
      fileName: '联影双C-DSA证明材料.zip',
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as UploadedFileRef;
    expect(uploaded).toMatchObject({
      fieldId: EVIDENCE_ZIP_FIELD_ID,
      originalName: '联影双C-DSA证明材料.zip',
      mimeType: 'application/zip',
      sizeBytes: zipBytes.byteLength,
    });

    const sameEnterprise = '上海联影医疗科技股份有限公司';

    // 1) Whole-machine with 2 subforms in the SAME category ('关键零部件') + 1 authentic .zip
    const sub1Res = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildWholeAnswers({
            enterprise: sameEnterprise,
            productName: '双C形臂血管造影X射线机',
            subforms: [
              {
                category: '关键零部件',
                ...buildTechnicalBlock('液态金属轴承大热容量球管'),
              },
              {
                category: '关键零部件',
                ...buildTechnicalBlock('高帧率CMOS数字平板探测器'),
              },
            ],
          }),
          files: [{ fileId: uploaded.fileId, fieldId: EVIDENCE_ZIP_FIELD_ID }],
        }),
      }),
      harness.env,
    );
    expect(sub1Res.status).toBe(201);
    const r1 = (await sub1Res.json()) as SubmitReceiptResponse;

    // 2) Same enterprise submits whole-machine WITHOUT subforms and WITHOUT attachment
    const sub2Res = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildWholeAnswers({
            enterprise: sameEnterprise,
            productName: '光子计数能谱CT系统',
            subforms: [],
          }),
          files: [],
        }),
      }),
      harness.env,
    );
    expect(sub2Res.status).toBe(201);
    const r2 = (await sub2Res.json()) as SubmitReceiptResponse;

    // 3) Same enterprise submits independent part (verifying supportingMachine is required -> 422 if empty, 201 when filled)
    const missingMachineRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildPartAnswers({
            enterprise: sameEnterprise,
            supportingMachine: '   ',
          }),
          files: [],
        }),
      }),
      harness.env,
    );
    expect(missingMachineRes.status).toBe(422);

    const sub3Res = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildPartAnswers({
            enterprise: sameEnterprise,
            productName: '超高场磁共振梯度功率放大器',
            category: '关键零部件',
            supportingMachine: '5.0T 全身超高场磁共振成像系统',
          }),
          files: [],
        }),
      }),
      harness.env,
    );
    expect(sub3Res.status).toBe(201);
    const r3 = (await sub3Res.json()) as SubmitReceiptResponse;

    expect(r1.seq).toBe(1);
    expect(r2.seq).toBe(2);
    expect(r3.seq).toBe(3);

    const storedRows = harness.d1.sqlite
      .prepare('SELECT seq, previous_receipt FROM submissions ORDER BY seq ASC')
      .all() as Array<{ seq: number; previous_receipt: string | null }>;
    expect(storedRows).toEqual([
      { seq: 1, previous_receipt: null },
      { seq: 2, previous_receipt: null },
      { seq: 3, previous_receipt: null },
    ]);
  });

  it('Scenario 2: intercepts fake/corrupted/empty/renamed-PDF ZIPs with 415, reclaims quota on R2 delete success, and retains status=deleting quota when R2 delete fails', async () => {
    // A. Pre-header & filename rejections (0 D1 reservations created)
    const wrongExtRes = await uploadZipBytes(makeSampleZipBytes(), {
      fileName: '证书扫描件.pdf',
    });
    expect(wrongExtRes.status).toBe(415);
    expect(((await wrongExtRes.json()) as { code: string }).code).toBe(
      'INVALID_FILE_EXTENSION',
    );

    const wrongFieldRes = await uploadZipBytes(makeSampleZipBytes(), {
      fieldId: 'qualificationFiles',
    });
    expect(wrongFieldRes.status).toBe(400);
    expect(((await wrongFieldRes.json()) as { code: string }).code).toBe(
      'INVALID_FILE_FIELD',
    );

    const gzipEncodingRes = await uploadZipBytes(makeSampleZipBytes(), {
      contentEncoding: 'gzip',
    });
    expect(gzipEncodingRes.status).toBe(415);
    expect(((await gzipEncodingRes.json()) as { code: string }).code).toBe(
      'UNSUPPORTED_CONTENT_ENCODING',
    );

    const multipartRes = await uploadZipBytes(makeSampleZipBytes(), {
      contentType: 'multipart/form-data; boundary=----FormBoundary',
    });
    expect(multipartRes.status).toBe(415);
    expect(((await multipartRes.json()) as { code: string }).code).toBe(
      'MULTIPART_NOT_SUPPORTED',
    );

    const noLenRes = await uploadZipBytes(makeSampleZipBytes(), {
      contentLengthOverride: null,
    });
    expect(noLenRes.status).toBe(411);
    expect(((await noLenRes.json()) as { code: string }).code).toBe('LENGTH_REQUIRED');

    const zeroLenRes = await uploadZipBytes(new Uint8Array(0), {
      contentLengthOverride: '0',
    });
    expect(zeroLenRes.status).toBe(400);
    expect(((await zeroLenRes.json()) as { code: string }).code).toBe('EMPTY_FILE');

    const over50MbRes = await uploadZipBytes(new Uint8Array(128), {
      contentLengthOverride: String(MAX_ZIP_UPLOAD_BYTES + 1),
    });
    expect(over50MbRes.status).toBe(413);
    expect(((await over50MbRes.json()) as { code: string }).code).toBe('FILE_TOO_LARGE');

    // B. 22-byte empty ZIP -> 415 EMPTY_OR_INVALID_ZIP & 0 quota
    const emptyZip = makeEmpty22ByteZip();
    const emptyZipRes = await uploadZipBytes(emptyZip, { fileName: '空压缩包.zip' });
    expect(emptyZipRes.status).toBe(415);
    expect(((await emptyZipRes.json()) as { code: string }).code).toBe(
      'EMPTY_OR_INVALID_ZIP',
    );
    expect(await getAccountedBytes()).toBe(0);

    // C. PDF renamed to .zip (>= 98 bytes, fails LFH magic before R2 put: r2Written = false) -> 415 & 0 quota
    const pdfDisguisedAsZip = new TextEncoder().encode(
      `%PDF-1.7\n${'0123456789abcdef'.repeat(12)}\n%%EOF`,
    );
    expect(pdfDisguisedAsZip.byteLength).toBeGreaterThanOrEqual(98);
    const pdfZipRes = await uploadZipBytes(pdfDisguisedAsZip, {
      fileName: '改后缀的PDF文件.zip',
    });
    expect(pdfZipRes.status).toBe(415);
    expect(await getAccountedBytes()).toBe(0);
    expect(harness.r2.store.size).toBe(0);

    // D. Forged header / corrupted tail .zip (valid LFH prefix -> streams to R2 -> fails EOCD/CD check: r2Written = true)
    // When R2 delete succeeds -> D1 row deleted, R2 object deleted, quota returns to 0!
    const corruptedTailZip = makeSampleZipBytes().slice();
    corruptedTailZip.fill(0xff, corruptedTailZip.byteLength - 18); // corrupt EOCD signature & fields
    const corruptOkDeleteRes = await uploadZipBytes(corruptedTailZip, {
      fileName: '尾部截断损坏包.zip',
    });
    expect(corruptOkDeleteRes.status).toBe(415);
    expect(((await corruptOkDeleteRes.json()) as { code: string }).code).toBe(
      'INVALID_ZIP_STRUCTURE',
    );
    expect(await getAccountedBytes()).toBe(0);
    expect(harness.r2.store.size).toBe(0);

    // E. Simulate R2 delete failure via r2.setFailOnDelete(true):
    // Corrupted tail .zip fails validation AFTER writing R2 -> status transitions to 'deleting' and quota is RETAINED!
    harness.r2.setFailOnDelete(true);
    const corruptFailDeleteRes = await uploadZipBytes(corruptedTailZip, {
      fileName: '删除失败保留配额.zip',
    });
    expect(corruptFailDeleteRes.status).toBe(415);
    expect(((await corruptFailDeleteRes.json()) as { code: string }).code).toBe(
      'INVALID_ZIP_STRUCTURE',
    );

    const retainedRows = harness.d1.sqlite
      .prepare('SELECT status, size_bytes FROM files')
      .all() as Array<{ status: string; size_bytes: number }>;
    expect(retainedRows).toEqual([
      { status: 'deleting', size_bytes: corruptedTailZip.byteLength },
    ]);
    expect(await getAccountedBytes()).toBe(corruptedTailZip.byteLength);
    expect(harness.r2.store.size).toBe(1);
  });

  it('Scenario 3: enforces atomic 5GB quota under concurrent 40MB uploads (1x 201 + 1x 507), and allows ready-attachment & no-attachment submits when quota is 100% full', async () => {
    // Pre-seed 4,940,000,000 bytes (60 MB remaining out of 5,000,000,000 bytes)
    seedAccountedQuotaBytes(4_940_000_000);
    expect(await getAccountedBytes()).toBe(4_940_000_000);

    const fortyMb = 40_000_000;
    const make40MbRequest = (name: string) =>
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(fortyMb),
          'X-Form-Slug': slug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': encodeURIComponent(name),
        },
        body: createExactSizeStreamingZip(fortyMb),
        // @ts-expect-error Node fetch duplex option required for ReadableStream body
        duplex: 'half',
      });

    // Fire two concurrent 40 MB uploads against 60 MB remaining quota
    const [resA, resB] = await Promise.all([
      app.fetch(make40MbRequest('并发上传A.zip'), harness.env),
      app.fetch(make40MbRequest('并发上传B.zip'), harness.env),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 507]);

    const winnerRes = resA.status === 201 ? resA : resB;
    const loserRes = resA.status === 507 ? resA : resB;

    const winnerFile = (await winnerRes.json()) as UploadedFileRef;
    expect(winnerFile.sizeBytes).toBe(fortyMb);

    const loserBody = (await loserRes.json()) as { code: string; error: string };
    expect(loserBody).toEqual({
      code: 'PROJECT_QUOTA_EXCEEDED',
      error: '错误：项目附件存储空间不足（总上限 5 GB），请移除附件后继续提交文字答卷',
    });

    expect(await getAccountedBytes()).toBe(4_980_000_000);

    // Fill the remaining 20,000,000 bytes to reach exact 5,000,000,000 bytes (100% full)
    const twentyMb = 20_000_000;
    const fillRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(twentyMb),
          'X-Form-Slug': slug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': encodeURIComponent('补满配额20MB.zip'),
        },
        body: createExactSizeStreamingZip(twentyMb),
        // @ts-expect-error Node fetch duplex option required for ReadableStream body
        duplex: 'half',
      }),
      harness.env,
    );
    expect(fillRes.status).toBe(201);
    expect(await getAccountedBytes()).toBe(PROJECT_QUOTA_LIMIT_BYTES);

    // Form status reflects remainingBytes = 0 and canUpload = false
    const statusAtFullRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}`),
      harness.env,
    );
    const statusAtFull = (await statusAtFullRes.json()) as PublicFormStatusResponse;
    expect(statusAtFull.quota).toEqual({
      quotaLimitBytes: PROJECT_QUOTA_LIMIT_BYTES,
      remainingBytes: 0,
      canUpload: false,
    });

    // Any new upload when 100% full -> rejected with 507 without writing R2
    const r2SizeBeforeOverflow = harness.r2.store.size;
    const overflowRes = await uploadZipBytes(makeSampleZipBytes(), {
      fileName: '超出5GB上限.zip',
    });
    expect(overflowRes.status).toBe(507);
    expect(harness.r2.store.size).toBe(r2SizeBeforeOverflow);

    // Submitting with already-uploaded 'ready' attachment succeeds (201) even at 100% quota
    const submitWithReadyZipRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildWholeAnswers({ productName: '配额满额前已传附件绑定产品' }),
          files: [{ fileId: winnerFile.fileId, fieldId: EVIDENCE_ZIP_FIELD_ID }],
        }),
      }),
      harness.env,
    );
    expect(submitWithReadyZipRes.status).toBe(201);

    // Submitting without attachment (files: []) ALSO succeeds (201) when quota is 100% full
    const submitTextOnlyRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          answers: buildPartAnswers({ productName: '配额满额纯文字填报部件' }),
          files: [],
        }),
      }),
      harness.env,
    );
    expect(submitTextOnlyRes.status).toBe(201);
  });

  it('Scenario 4: blocks binding of uploading or deleting files in submit with 422 ATTACHMENT_INVALID, atomically rolls back submissions to 0 rows, and handles 409 UPLOAD_EXPIRED race', async () => {
    const uploadingFileId = '22222222-2222-4222-8222-222222222221';
    const deletingFileId = '22222222-2222-4222-8222-222222222222';
    const missingFileId = '22222222-2222-4222-8222-222222222229';

    harness.d1.sqlite
      .prepare(
        `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at)
         VALUES
           (?, 'uploads/2026-12/uploading.zip', 'evidenceZip', 'up.zip', 'application/zip', 2048, 'uploading', 1765900000, 1765900900),
           (?, 'uploads/2026-12/deleting.zip', 'evidenceZip', 'del.zip', 'application/zip', 2048, 'deleting', 1765900000, NULL)`,
      )
      .run(uploadingFileId, deletingFileId);

    for (const invalidId of [uploadingFileId, deletingFileId, missingFileId]) {
      const res = await app.fetch(
        new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            answers: buildWholeAnswers(),
            files: [{ fileId: invalidId, fieldId: EVIDENCE_ZIP_FIELD_ID }],
          }),
        }),
        harness.env,
      );

      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        code: 'ATTACHMENT_INVALID',
        error: '错误：所提交的附件不存在或字段不匹配，请重新上传后再试',
      });
    }

    const subCount = await harness.d1
      .prepare('SELECT COUNT(*) AS cnt FROM submissions')
      .first<number>('cnt');
    const linkCount = await harness.d1
      .prepare('SELECT COUNT(*) AS cnt FROM submission_files')
      .first<number>('cnt');
    expect(subCount).toBe(0);
    expect(linkCount).toBe(0);

    // Simulate lease expiry sweeper flipping status='uploading' -> 'deleting' mid-upload right as R2 put completes
    harness.d1.sqlite.prepare('DELETE FROM files').run();
    const originalPut = harness.r2.put.bind(harness.r2);
    harness.r2.put = async (key, value, options) => {
      const result = await originalPut(key, value, options);
      harness.d1.sqlite
        .prepare("UPDATE files SET status = 'deleting' WHERE r2_key = ?")
        .run(key);
      return result;
    };

    const expiredUploadRes = await uploadZipBytes(makeSampleZipBytes(), {
      fileName: '租约超时竞争.zip',
    });
    expect(expiredUploadRes.status).toBe(409);
    expect(((await expiredUploadRes.json()) as { code: string }).code).toBe('UPLOAD_EXPIRED');
    expect(await getAccountedBytes()).toBe(0);
    expect(harness.r2.store.size).toBe(0);
  });

  it('Scenario 5: supports concurrent Idempotency-Key replay, post-close 200/409/410 semantics, >64KiB (<256KiB) 12-subform payloads, and rate-limit guards', async () => {
    // Build a realistic 12-subform Chinese multiline payload > 64 KiB (65,536 B) and < 256 KiB (262,144 B)
    const detailedNote = `\n临床与工程验证详述：${'高分辨低剂量血管造影核心参数逐项对标与可靠性寿命试验数据记录；'.repeat(28)}`;
    const twelveSubforms: WholeSubformItem[] = Array.from({ length: 12 }, (_, idx) => ({
      category: '关键零部件',
      ...buildTechnicalBlock(`配套核心部件第${idx + 1}项`, detailedNote),
    }));

    const largeRawBody = JSON.stringify({
      answers: buildWholeAnswers({
        enterprise: '北京万东医疗科技股份有限公司',
        productName: '新一代智能介入血管造影系统',
        subforms: twelveSubforms,
      }),
      files: [],
    });
    const largeByteLen = new TextEncoder().encode(largeRawBody).byteLength;
    expect(largeByteLen).toBeGreaterThan(65_536);
    expect(largeByteLen).toBeLessThan(MAX_SUBMIT_PAYLOAD_BYTES);

    const idemKey = crypto.randomUUID();
    const makeSubmitReq = (key: string, body: string) =>
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body,
      });

    // Concurrent replay with identical Idempotency-Key -> only 1 submission row generated
    const [cRes1, cRes2] = await Promise.all([
      app.fetch(makeSubmitReq(idemKey, largeRawBody), harness.env),
      app.fetch(makeSubmitReq(idemKey, largeRawBody), harness.env),
    ]);

    expect([cRes1.status, cRes2.status].sort((a, b) => a - b)).toEqual([200, 201]);
    const cBody1 = (await cRes1.json()) as SubmitReceiptResponse;
    const cBody2 = (await cRes2.json()) as SubmitReceiptResponse;
    expect(cBody1.receipt).toBe(cBody2.receipt);
    expect(cBody1.seq).toBe(1);
    expect(cBody2.seq).toBe(1);

    // Close collection
    await harness.d1.prepare('UPDATE collection_config SET is_open = 0 WHERE id = 1').run();

    // Post-close: same key + identical body -> 200 original receipt
    const postCloseSameRes = await app.fetch(
      makeSubmitReq(idemKey, largeRawBody),
      harness.env,
    );
    expect(postCloseSameRes.status).toBe(200);
    const postCloseSameBody = (await postCloseSameRes.json()) as SubmitReceiptResponse;
    expect(postCloseSameBody).toEqual({
      receipt: cBody1.receipt,
      seq: 1,
      submittedAt: cBody1.submittedAt,
      idempotent: true,
    });

    // Post-close: same key + different body -> 409 IDEMPOTENCY_KEY_CONFLICT
    const mutatedBody = JSON.stringify({
      answers: buildWholeAnswers({
        enterprise: '北京万东医疗科技股份有限公司（篡改重放）',
        subforms: [],
      }),
      files: [],
    });
    const postCloseConflictRes = await app.fetch(
      makeSubmitReq(idemKey, mutatedBody),
      harness.env,
    );
    expect(postCloseConflictRes.status).toBe(409);
    expect(((await postCloseConflictRes.json()) as { code: string }).code).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // Post-close: new key -> 410 COLLECTION_CLOSED
    const postCloseNewKeyRes = await app.fetch(
      makeSubmitReq(crypto.randomUUID(), largeRawBody),
      harness.env,
    );
    expect(postCloseNewKeyRes.status).toBe(410);

    // Post-close: file upload -> 410 COLLECTION_CLOSED before touching R2
    const closedUploadRes = await uploadZipBytes(makeSampleZipBytes(), {
      fileName: '停收后上传.zip',
    });
    expect(closedUploadRes.status).toBe(410);
    expect(harness.r2.store.size).toBe(0);

    // Re-open collection and verify > 256 KiB payload is rejected with 413
    await harness.d1.prepare('UPDATE collection_config SET is_open = 1 WHERE id = 1').run();
    const over256KiBBody = JSON.stringify({
      answers: {
        enterprise: '超限测试',
        padding: '医'.repeat(90_000), // > 270,000 UTF-8 bytes
      },
      files: [],
    });
    const over256Res = await app.fetch(
      makeSubmitReq(crypto.randomUUID(), over256KiBBody),
      harness.env,
    );
    expect(over256Res.status).toBe(413);
    expect(await over256Res.json()).toEqual({
      code: 'PAYLOAD_TOO_LARGE',
      error: '错误：提交报文体积超过 256 KiB 上限',
    });

    // Rate-limit guards on UPLOAD_LIMIT & SUBMIT_LIMIT
    harness.setUploadAllowed(false);
    const rateLimitedUpload = await uploadZipBytes(makeSampleZipBytes());
    expect(rateLimitedUpload.status).toBe(429);
    harness.setUploadAllowed(true);

    harness.setSubmitAllowed(false);
    const rateLimitedSubmit = await app.fetch(
      makeSubmitReq(crypto.randomUUID(), largeRawBody),
      harness.env,
    );
    expect(rateLimitedSubmit.status).toBe(429);
    harness.setSubmitAllowed(true);

    // Confirm total submission count is still 1
    const totalSubmissions = await harness.d1
      .prepare('SELECT COUNT(*) AS cnt FROM submissions')
      .first<number>('cnt');
    expect(totalSubmissions).toBe(1);
  });
});
