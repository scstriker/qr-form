import * as ExcelJSNamespace from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminOverviewResponse,
  AdminSubmissionsListResponse,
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
  WHOLE_SUBFORM_CATEGORIES,
} from '../shared/template';
import {
  exportPartSideExcel,
  exportWholeSideExcel,
  generateMedicalSideXlsxBytes,
} from '../src/admin/exporters';
import { PART_EXCEL_FILENAME, WHOLE_EXCEL_FILENAME } from '../src/admin/utils/export-core';
import { createApp } from '../worker/src/index';
import { clearJwksCache } from '../worker/src/middleware/access';
import {
  createTestHarness,
  createUpgradedLegacyTestDatabase,
  type TestHarnessContext,
} from './helpers/mock-cf-env';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, chunk: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.byteLength; i += 1) {
    c = CRC32_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

/**
 * 构造总字节数精确等于 `exactTotalBytes` 的真实合法单条目 Store (method=0) `.zip` 有界分块流：
 * - 全程仅复用单个 64 KiB 模式块计算真实 IEEE 802.3 CRC-32 并按需吐出分块，不在测试侧预分配 10 MB 连续缓冲；
 * - LFH (30+N) + Payload + CDH (46+N) + EOCD (22) === exactTotalBytes，中央目录位于末尾 < 100 B 处（512 KiB 尾环缓冲窗口内）。
 */
function createExactSizeAuthenticZipStream(
  exactTotalBytes: number,
  chunkSize = 65_536,
  entryFileName = 'clinical-evidence-report.pdf',
): {
  stream: ReadableStream<Uint8Array>;
  payloadBytes: number;
  crc32: number;
  centralDirOffset: number;
} {
  const nameBytes = new TextEncoder().encode(entryFileName);
  const lfhSize = 30 + nameBytes.byteLength;
  const cdhSize = 46 + nameBytes.byteLength;
  const eocdSize = 22;
  const framingOverhead = lfhSize + cdhSize + eocdSize;

  if (exactTotalBytes <= framingOverhead) {
    throw new RangeError(
      `exactTotalBytes (${exactTotalBytes}) must exceed ZIP framing overhead (${framingOverhead})`,
    );
  }

  const payloadBytes = exactTotalBytes - framingOverhead;

  // 64 KiB ASCII deterministic block (contains zero 'PK\x03\x04' sequences)
  const patternBlock = new Uint8Array(chunkSize);
  const lineTemplate = new TextEncoder().encode(
    '%ITEI-MEDICAL-EQUIP-2026-BENCHMARK-DATA-LINE-0123456789ABCDEF\n',
  );
  for (let i = 0; i < chunkSize; i += 1) {
    patternBlock[i] = lineTemplate[i % lineTemplate.byteLength]!;
  }

  // Precompute exact CRC-32 over payloadBytes in O(1) memory
  let crc = 0;
  let remainingForCrc = payloadBytes;
  while (remainingForCrc > 0) {
    const take = Math.min(chunkSize, remainingForCrc);
    crc = updateCrc32(
      crc,
      take === chunkSize ? patternBlock : patternBlock.subarray(0, take),
    );
    remainingForCrc -= take;
  }

  // 1. Local File Header (30 + nameLen bytes)
  const lfh = new Uint8Array(lfhSize);
  writeU32LE(lfh, 0, 0x04034b50);
  writeU16LE(lfh, 4, 20); // version needed 2.0
  writeU16LE(lfh, 6, 0); // flags = 0
  writeU16LE(lfh, 8, 0); // method = 0 (Store)
  writeU16LE(lfh, 10, 0);
  writeU16LE(lfh, 12, 0x0021);
  writeU32LE(lfh, 14, crc);
  writeU32LE(lfh, 18, payloadBytes);
  writeU32LE(lfh, 22, payloadBytes);
  writeU16LE(lfh, 26, nameBytes.byteLength);
  writeU16LE(lfh, 28, 0);
  lfh.set(nameBytes, 30);

  // 2. Central Directory Header (46 + nameLen bytes) + EOCD (22 bytes)
  const centralDirOffset = lfhSize + payloadBytes;
  const trailer = new Uint8Array(cdhSize + eocdSize);
  writeU32LE(trailer, 0, 0x02014b50);
  writeU16LE(trailer, 4, 20);
  writeU16LE(trailer, 6, 20);
  writeU16LE(trailer, 8, 0);
  writeU16LE(trailer, 10, 0);
  writeU16LE(trailer, 12, 0);
  writeU16LE(trailer, 14, 0x0021);
  writeU32LE(trailer, 16, crc);
  writeU32LE(trailer, 20, payloadBytes);
  writeU32LE(trailer, 24, payloadBytes);
  writeU16LE(trailer, 28, nameBytes.byteLength);
  writeU16LE(trailer, 30, 0);
  writeU16LE(trailer, 32, 0);
  writeU16LE(trailer, 34, 0);
  writeU16LE(trailer, 36, 0);
  writeU32LE(trailer, 38, 0);
  writeU32LE(trailer, 42, 0); // localHeaderOffset = 0
  trailer.set(nameBytes, 46);

  const eocdPos = cdhSize;
  writeU32LE(trailer, eocdPos + 0, 0x06054b50);
  writeU16LE(trailer, eocdPos + 4, 0);
  writeU16LE(trailer, eocdPos + 6, 0);
  writeU16LE(trailer, eocdPos + 8, 1);
  writeU16LE(trailer, eocdPos + 10, 1);
  writeU32LE(trailer, eocdPos + 12, cdhSize);
  writeU32LE(trailer, eocdPos + 16, centralDirOffset);
  writeU16LE(trailer, eocdPos + 20, 0);

  let phase: 'lfh' | 'payload' | 'trailer' | 'done' = 'lfh';
  let payloadRemaining = payloadBytes;

  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (phase === 'lfh') {
          controller.enqueue(lfh);
          phase = 'payload';
          return;
        }
        if (phase === 'payload') {
          if (payloadRemaining > 0) {
            const take = Math.min(chunkSize, payloadRemaining);
            const chunk =
              take === chunkSize
                ? patternBlock.slice()
                : patternBlock.subarray(0, take).slice();
            payloadRemaining -= take;
            controller.enqueue(chunk);
            if (payloadRemaining === 0) {
              phase = 'trailer';
            }
            return;
          }
          phase = 'trailer';
        }
        if (phase === 'trailer') {
          controller.enqueue(trailer);
          phase = 'done';
          controller.close();
        }
      },
    },
    { highWaterMark: 2 },
  );

  return {
    stream,
    payloadBytes,
    crc32: crc,
    centralDirOffset,
  };
}

function buildRealisticWholeWith15SubformsAnswers(): WholeSubmissionAnswers {
  const buildDetailedMultilineSpec = (prefix: string, itemIndex: number) => ({
    techItem: `${prefix}核心子系统与高精度临床成像模块（第${itemIndex}项）`,
    indicator: [
      `1. 空间分辨率（高对比度线对调制传递函数 MTF@10%）：核心成像视野内各向同性体素分辨能力（项#${itemIndex}）`,
      '2. 探测器动态范围与低剂量信噪比（量子探测效率 DQE@0.5lp/mm 及暗电流漂移抑制水平）',
      '3. 高速实时采样帧率与多能谱通道同步采集时间抖动（皮秒级门控触发同步精度）',
      '4. 连续满负荷临床扫描热稳定性与平均无故障运行时间（MTBF 加速寿命试验考核指标）',
      '5. 极端电磁兼容与低温超导/真空密封长期服役衰减率（年度漂移百分比上限）',
      '6. 临床图像重建伪影抑制指数与冠脉微血管/肿瘤微小病灶检出对比度噪声比（CNR）',
    ].join('\n'),
    intl: [
      `国际对标已获批上市产品（德国西门子医疗 Siemens Healthineers / 美国通用电气医疗 GE HealthCare / 荷兰飞利浦医疗已备案型号 Ref-${2020 + itemIndex}）：`,
      '1. 空间分辨率：高对比度空间分辨率达到 5.2 lp/mm（各向同性体素 ≤ 0.20 mm），MTF@10% ≥ 42 lp/cm；',
      '2. 动态范围与量子效率：有效动态范围 ≥ 16 bit（96 dB），零频量子探测效率 DQE(0) ≥ 78%，暗电流 ≤ 15 pA/cm²；',
      '3. 采集帧率与同步抖动：双平面全画幅连续采集速率 ≥ 60 fps，多通道同步时间抖动 ≤ 35 ps；',
      '4. 连续服役可靠性：三级甲等医院日均 120 例满负荷连续运行下 MTBF ≥ 12,000 小时，关键部件质保周期 ≥ 5 年；',
      '5. 已取得美国 FDA 510(k) 认证、欧盟 CE MDR 认证及中国国家药监局 NMPA 进口三类医疗器械注册证（注册证编号已公开备案）。',
    ].join('\n'),
    domestic: [
      `国内现有技术与产业化现状（国内头部医疗装备整机企业、科研院所及核心配套厂商现役产品/工程样机对比分析 #${itemIndex}）：`,
      '1. 空间分辨率：国内已获证主流型号空间分辨率约 3.4 ~ 4.0 lp/mm，超高清微米级焦点控制与散射校正算法仍存在代差；',
      '2. 动态范围与低剂量表现：常规扫描模式下动态范围 14 ~ 16 bit，但在极低辐射剂量（< 0.3 mSv）条件下电子学本底噪声偏高约 35%；',
      '3. 采集帧率与高速读出：全画幅帧率普遍在 30 fps 左右，高帧率模式下存在热功耗上升与图像滞后（Lag ≤ 0.8%）问题；',
      '4. 产业链供应链瓶颈：高端长寿命核心部件及车规/医规级抗辐射专用芯片仍部分依赖进口采购，批量一致性与良率亟待提升；',
      '5. 目前已完成第二代工程样机台架验证，正在开展多中心动物实验与型式检验前摸底测试。',
    ].join('\n'),
    goal2030: [
      `2030 年阶段性攻关目标（与上述 6 项核心指标逐条严格对应，完成三类医疗器械注册检验与多中心临床试验 #${itemIndex}）：`,
      '1. 空间分辨率：实现 ≥ 4.8 lp/mm（各向同性体素 ≤ 0.22 mm），核心视野 MTF@10% ≥ 38 lp/cm；',
      '2. 动态范围与量子效率：有效动态范围达到 16 bit，零频量子探测效率 DQE(0) ≥ 75%，极低剂量电子学噪声降低 30% 以上；',
      '3. 采集帧率与同步精度：全画幅连续采集速率 ≥ 50 fps，多通道时间同步抖动控制在 ≤ 50 ps；',
      '4. 可靠性与国产化率：整机及核心子系统 MTBF ≥ 10,000 小时，关键原材料与核心元器件自主可控国产化率 ≥ 85%，取得 NMPA 注册证。',
    ].join('\n'),
    goal2035: [
      `2035 年最终领先目标（全面达到并局部超越国际同期旗舰产品水平，实现规模化临床推广与国际市场准入 #${itemIndex}）：`,
      '1. 空间分辨率：突破 ≥ 5.5 lp/mm（各向同性体素 ≤ 0.18 mm），结合光子计数与智能重建实现亚百微米级病灶清晰显影；',
      '2. 动态范围与量子效率：多能谱动态范围 ≥ 18 bit，零频量子探测效率 DQE(0) ≥ 82%，患者辐射剂量较传统设备降低 50% 以上；',
      '3. 采集帧率与同步精度：全画幅四维动态采集速率 ≥ 90 fps，通道间同步抖动 ≤ 20 ps，残影滞后 Lag ≤ 0.10%；',
      '4. 可靠性与产业生态：MTBF ≥ 16,000 小时，核心部件与芯片级元器件实现 100% 自主研发与批量稳定供货，通过 FDA / CE 国际认证。',
    ].join('\n'),
    evidence: [
      `证明材料说明（配套项 #${itemIndex}）：`,
      '1. 国家药品监督管理局（NMPA）医疗器械公开备案检索链接及国际竞品技术白皮书参数页截图（已打包入随附 10MB 标准证明材料 ZIP 压缩包）；',
      '2. 国家级医疗器械质量监督检验中心出具的委托摸底检测报告编号、第三方计量校准证书及发明专利授权公告号清单。',
    ].join('\n'),
  });

  const subforms: WholeSubformItem[] = Array.from({ length: 15 }, (_, idx) => {
    const category = WHOLE_SUBFORM_CATEGORIES[idx % WHOLE_SUBFORM_CATEGORIES.length]!;
    return {
      category,
      ...buildDetailedMultilineSpec(`配套部件${String(idx + 1).padStart(2, '0')}（${category}）`, idx + 1),
    };
  });

  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise: '北京华医智影高端医疗装备创新研究院有限公司',
    contactName: '林致远',
    phone: '13810246810',
    productName: '光子计数双C形臂介入血管造影与多模态术中导航X射线系统',
    productType: '短板产品',
    whole: buildDetailedMultilineSpec('光子计数双C形臂介入血管造影整机主系统', 0),
    subforms,
  };
}

describe('Batch 3-E: 10MB Streaming Upload Benchmark, 64KiB/256KiB Chinese Multiline Payload & Legacy Data Isolation', () => {
  let activeHarnesses: TestHarnessContext[] = [];

  afterEach(() => {
    for (const h of activeHarnesses) {
      h.cleanup();
    }
    activeHarnesses = [];
    vi.restoreAllMocks();
  });

  it('1. streams an exact 10,000,000-byte authentic .zip via POST /api/v1/files (201, 1 R2 put, 0 R2 get) and blocks 10,000,001 bytes with 413 (0 R2 put)', async () => {
    clearJwksCache();
    const harness = await createTestHarness();
    activeHarnesses.push(harness);

    const app = createApp();
    const slug = FORM_TEMPLATE.defaultSlug;

    const putSpy = vi.spyOn(harness.r2, 'put');
    const getSpy = vi.spyOn(harness.r2, 'get');
    const deleteSpy = vi.spyOn(harness.r2, 'delete');

    expect(MAX_ZIP_UPLOAD_BYTES).toBe(10_000_000);

    const zip10Mb = createExactSizeAuthenticZipStream(10_000_000, 65_536);

    const heapBeforeBytes = process.memoryUsage().heapUsed;
    const t0 = performance.now();

    const uploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': '10000000',
          'X-Form-Slug': slug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': encodeURIComponent('整机全套型式检验与注册证明材料_10MB满额.zip'),
        },
        body: zip10Mb.stream,
        // @ts-expect-error Node fetch duplex streaming requirement for ReadableStream request bodies
        duplex: 'half',
      }),
      harness.env,
    );

    const elapsedMs = performance.now() - t0;
    const heapAfterBytes = process.memoryUsage().heapUsed;

    expect(uploadRes.status).toBe(201);
    const uploadedRef = (await uploadRes.json()) as UploadedFileRef;
    expect(uploadedRef.sizeBytes).toBe(10_000_000);
    expect(uploadedRef.mimeType).toBe('application/zip');
    expect(uploadedRef.fieldId).toBe(EVIDENCE_ZIP_FIELD_ID);

    // Verify R2 operation counts: strictly 1 put, 0 get (CD in 512 KiB tail window), 0 delete
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(0);
    expect(deleteSpy).toHaveBeenCalledTimes(0);

    // Verify D1 files metadata row is finalized to status='ready' and size_bytes=10,000,000
    const dbFileRow = await harness.d1
      .prepare(
        `SELECT file_id, size_bytes, status, expires_at, mime_type
         FROM files
         WHERE file_id = ?1`,
      )
      .bind(uploadedRef.fileId)
      .first<{
        file_id: string;
        size_bytes: number;
        status: string;
        expires_at: number | null;
        mime_type: string;
      }>();

    expect(dbFileRow).toEqual({
      file_id: uploadedRef.fileId,
      size_bytes: 10_000_000,
      status: 'ready',
      expires_at: null,
      mime_type: 'application/zip',
    });

    console.info(
      `[Benchmark 1] 10,000,000B ZIP upload -> HTTP ${uploadRes.status}, elapsed=${elapsedMs.toFixed(1)}ms, R2 put=${putSpy.mock.calls.length}, R2 get=${getSpy.mock.calls.length}, heapDeltaMiB=${((heapAfterBytes - heapBeforeBytes) / (1024 * 1024)).toFixed(2)}`,
    );

    // Now test 10,000,001 bytes -> rejected immediately with 413 FILE_TOO_LARGE and 0 R2 puts
    putSpy.mockClear();
    getSpy.mockClear();
    deleteSpy.mockClear();

    const zipOverLimit = createExactSizeAuthenticZipStream(10_000_001, 65_536);
    const overRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': '10000001',
          'X-Form-Slug': slug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': encodeURIComponent('超限压缩包_10000001B.zip'),
        },
        body: zipOverLimit.stream,
        // @ts-expect-error Node fetch duplex streaming requirement
        duplex: 'half',
      }),
      harness.env,
    );

    expect(overRes.status).toBe(413);
    const overErr = (await overRes.json()) as { code: string; error: string };
    expect(overErr.code).toBe('FILE_TOO_LARGE');
    expect(putSpy).toHaveBeenCalledTimes(0);
    expect(getSpy).toHaveBeenCalledTimes(0);

    const fileRowCount = await harness.d1
      .prepare(`SELECT COUNT(*) AS cnt FROM files`)
      .first<number>('cnt');
    expect(fileRowCount).toBe(1);
  });

  it('2. round-trips a 70 KiB ~ 180 KiB UTF-8 whole+15-subforms Chinese multiline payload (> 64 KiB, <= 256 KiB) without truncation and rejects > 262,144-byte payloads with 413', async () => {
    clearJwksCache();
    const harness = await createTestHarness();
    activeHarnesses.push(harness);

    const adminJwt = await harness.signAdminToken();
    const app = createApp();
    const slug = FORM_TEMPLATE.defaultSlug;

    expect(MAX_SUBMIT_PAYLOAD_BYTES).toBe(262_144);

    const answers15 = buildRealisticWholeWith15SubformsAnswers();
    expect(answers15.subforms).toHaveLength(15);

    const bodyJson = JSON.stringify({
      answers: answers15,
      files: [],
    });
    const utf8ByteLength = new TextEncoder().encode(bodyJson).byteLength;

    // Verify UTF-8 payload sits squarely inside [70 KiB, 180 KiB] (71,680 ~ 184,320 bytes), proving 64 KiB (65,536 B) was insufficient
    expect(utf8ByteLength).toBeGreaterThan(65_536);
    expect(utf8ByteLength).toBeGreaterThanOrEqual(70 * 1024);
    expect(utf8ByteLength).toBeLessThanOrEqual(180 * 1024);

    const t0 = performance.now();
    const submitRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: bodyJson,
      }),
      harness.env,
    );
    const submitElapsedMs = performance.now() - t0;

    expect(submitRes.status).toBe(201);
    const receiptBody = (await submitRes.json()) as { seq: number; receipt: string };
    expect(receiptBody.seq).toBe(1);

    // Read back via GET /admin/api/v1/submissions and assert lossless preservation of all 15 subforms
    const listRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions?status=active', {
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as AdminSubmissionsListResponse;
    expect(listData.items).toHaveLength(1);

    const savedAnswers = listData.items[0]!.answers as unknown as WholeSubmissionAnswers;
    expect(savedAnswers).toEqual(answers15);
    expect(savedAnswers.subforms).toHaveLength(15);
    expect(savedAnswers.subforms[14]!.evidence).toBe(answers15.subforms[14]!.evidence);

    // Construct an oversized > 262,144-byte UTF-8 payload (both via body byte count and Content-Length) -> rejected with 413 PAYLOAD_TOO_LARGE
    const hugePadding = '高分辨率光子计数探测器临床验证多中心试验原始数据详表\n'.repeat(80); // ~6.1 KiB UTF-8 per field
    const oversizedSubforms: WholeSubformItem[] = Array.from({ length: 12 }, (_, idx) => ({
      category: WHOLE_SUBFORM_CATEGORIES[idx % WHOLE_SUBFORM_CATEGORIES.length]!,
      techItem: `超大容量压力测试配套项-${idx + 1}`,
      indicator: hugePadding.slice(0, 3800),
      intl: hugePadding.slice(0, 3800),
      domestic: hugePadding.slice(0, 3800),
      goal2030: hugePadding.slice(0, 3800),
      goal2035: hugePadding.slice(0, 3800),
      evidence: hugePadding.slice(0, 3800),
    }));

    const oversizedJson = JSON.stringify({
      answers: {
        ...answers15,
        subforms: oversizedSubforms,
      },
      files: [],
    });
    const oversizedUtf8Bytes = new TextEncoder().encode(oversizedJson).byteLength;
    expect(oversizedUtf8Bytes).toBeGreaterThan(262_144);

    // Test without explicit Content-Length header so body UTF-8 byte enforcement is verified directly
    const rejectBodyRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: oversizedJson,
      }),
      harness.env,
    );
    expect(rejectBodyRes.status).toBe(413);
    const rejectBodyPayload = (await rejectBodyRes.json()) as { code: string; error: string };
    expect(rejectBodyPayload.code).toBe('PAYLOAD_TOO_LARGE');

    // Also test exact boundary 262,145-byte Content-Length precheck
    const rejectHeaderRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '262145',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: oversizedJson,
      }),
      harness.env,
    );
    expect(rejectHeaderRes.status).toBe(413);
    expect(((await rejectHeaderRes.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');

    // Confirm no silent truncation or partial write occurred in D1
    const totalSubCount = await harness.d1
      .prepare(`SELECT COUNT(*) AS cnt FROM submissions`)
      .first<number>('cnt');
    expect(totalSubCount).toBe(1);

    console.info(
      `[Benchmark 2] 15-subform Chinese payload=${utf8ByteLength}B (${(utf8ByteLength / 1024).toFixed(2)} KiB) -> 201 in ${submitElapsedMs.toFixed(1)}ms; oversized=${oversizedUtf8Bytes}B (${(oversizedUtf8Bytes / 1024).toFixed(2)} KiB) -> 413 PAYLOAD_TOO_LARGE`,
    );
  });

  it('3. isolates upgraded v2.1 legacy demo records from formal whole/part filters & Excel workbooks while counting shared 15MB legacy files once in usedBytes', async () => {
    clearJwksCache();
    const sharedLegacyFileId = '15151515-1515-4515-8515-151515151515';
    const legacyPhysicalBytes = 15_000_000;

    // 1. Seed 2 legacy v2.1 demo submissions sharing a single 15 MB legacy PDF attachment, then run 0002 migration
    const upgradedDb = createUpgradedLegacyTestDatabase((legacyDb) => {
      legacyDb.sqlite
        .prepare(
          `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sharedLegacyFileId,
          `uploads/2026/12/${sharedLegacyFileId}.pdf`,
          'qualificationFiles',
          '旧版仪器仪表征集资质附件_15MB.pdf',
          'application/pdf',
          legacyPhysicalBytes,
          1797300000,
        );

      const insertLegacySub = legacyDb.sqlite.prepare(
        `INSERT INTO submissions (seq, receipt, request_key, payload_hash, previous_receipt, answers_json, status, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      );
      insertLegacySub.run(
        1,
        'F261215-OLDV21A001',
        'legacy-idem-key-1',
        'legacy-hash-1',
        null,
        JSON.stringify({
          companyName: '北京旧版精密仪器演示企业一号',
          creditCode: '91110108551385082Q',
          productCategory: '智能检测装备',
        }),
        1797300100,
      );
      insertLegacySub.run(
        2,
        'F261215-OLDV21A002',
        'legacy-idem-key-2',
        'legacy-hash-2',
        'F261215-OLDV21A001',
        JSON.stringify({
          companyName: '北京旧版精密仪器演示企业一号（72h修订）',
          creditCode: '91110108551385082Q',
          productCategory: '科学测试分析仪器',
        }),
        1797300200,
      );

      const insertLink = legacyDb.sqlite.prepare(
        `INSERT INTO submission_files (submission_seq, file_id, ordinal) VALUES (?, ?, ?)`,
      );
      // Both legacy submissions reference the SAME 15 MB physical file
      insertLink.run(1, sharedLegacyFileId, 0);
      insertLink.run(2, sharedLegacyFileId, 0);
    });

    const harness = await createTestHarness({ DB: upgradedDb });
    activeHarnesses.push(harness);

    try {
      const adminJwt = await harness.signAdminToken();
      const app = createApp();
      const slug = FORM_TEMPLATE.defaultSlug;

      // 2. Upload new ZIPs & submit 1 formal whole-machine submission and 1 formal part submission via createApp()
      const wholeZipBytes = 120_000;
      const partZipBytes = 80_000;

      const uploadZipHelper = async (exactBytes: number, fileName: string): Promise<string> => {
        const { stream } = createExactSizeAuthenticZipStream(exactBytes, 32_768);
        const res = await app.fetch(
          new Request('https://form.sensor-cloud.org/api/v1/files', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/zip',
              'Content-Length': String(exactBytes),
              'X-Form-Slug': slug,
              'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
              'X-File-Name': encodeURIComponent(fileName),
            },
            body: stream,
            // @ts-expect-error Node fetch duplex streaming requirement
            duplex: 'half',
          }),
          harness.env,
        );
        expect(res.status).toBe(201);
        return ((await res.json()) as UploadedFileRef).fileId;
      };

      const wholeFileId = await uploadZipHelper(wholeZipBytes, '联影高端血管造影整机证明材料.zip');
      const partFileId = await uploadZipHelper(partZipBytes, '奕瑞平板探测器部件证明材料.zip');

      const wholeSubmitRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            answers: {
              templateVersion: MEDICAL_TEMPLATE_VERSION,
              enterpriseType: 'whole',
              enterprise: '上海联影智造医疗装备股份有限公司',
              contactName: '陈明哲',
              phone: '13911223344',
              productName: '双C形臂血管造影X射线机',
              productType: '短板产品',
              whole: {
                techItem: '双C形臂血管造影整机',
                indicator: '空间分辨率\n动态范围',
                intl: '德国西门子 ARTIS icono biplane：5lp/mm',
                domestic: '联影单C uAngio 960：3.25lp/mm',
                goal2030: '空间分辨率 ≥ 4.8lp/mm',
                goal2035: '空间分辨率 ≥ 5.2lp/mm',
                evidence: 'NMPA 注册检验报告见随附压缩包',
              },
              subforms: [
                {
                  category: '关键零部件',
                  techItem: 'DSA数字平板探测器',
                  indicator: '像素尺寸\n最大帧率',
                  intl: '美国 Varex PaxScan 3030X：194μm',
                  domestic: '奕瑞 Pluto 0909X：150μm',
                  goal2030: '像素尺寸 ≤ 140μm',
                  goal2035: '像素尺寸 ≤ 120μm',
                  evidence: '',
                },
              ],
            },
            files: [{ fileId: wholeFileId, fieldId: EVIDENCE_ZIP_FIELD_ID }],
          }),
        }),
        harness.env,
      );
      expect(wholeSubmitRes.status).toBe(201);
      const wholeCreated = (await wholeSubmitRes.json()) as { seq: number; receipt: string };

      const partSubmitRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            answers: {
              templateVersion: MEDICAL_TEMPLATE_VERSION,
              enterpriseType: 'part',
              enterprise: '上海奕瑞光电子科技股份有限公司',
              contactName: '周怀宇',
              phone: '13755667788',
              productName: '超高速低剂量CMOS平板探测器',
              category: '关键零部件',
              supportingMachine: '双C形臂血管造影X射线机（DSA）',
              part: {
                techItem: '晶圆级CMOS动态X射线探测器',
                indicator: '有效感光面积\n帧速率',
                intl: '日本滨松 Hamamatsu 已备案型号：30fps',
                domestic: '奕瑞工程样机：45fps',
                goal2030: '满画幅 ≥ 60fps',
                goal2035: '满画幅 ≥ 90fps',
                evidence: '第三方检测报告见随附压缩包',
              },
            },
            files: [{ fileId: partFileId, fieldId: EVIDENCE_ZIP_FIELD_ID }],
          }),
        }),
        harness.env,
      );
      expect(partSubmitRes.status).toBe(201);
      const partCreated = (await partSubmitRes.json()) as { seq: number; receipt: string };

      // 3. Verify GET /admin/api/v1/overview counts shared 15 MB legacy attachment ONCE + both new ZIPs
      const overviewRes = await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
          headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
        }),
        harness.env,
      );
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as AdminOverviewResponse;

      const expectedUsedBytes = legacyPhysicalBytes + wholeZipBytes + partZipBytes; // 15,200,000
      expect(overview.totalActive).toBe(4);
      expect(overview.usedBytes).toBe(expectedUsedBytes);
      expect(overview.reservedBytes).toBe(0);
      expect(overview.totalFileBytes).toBe(expectedUsedBytes);
      expect(overview.quotaLimitBytes).toBe(PROJECT_QUOTA_LIMIT_BYTES);
      expect(overview.remainingBytes).toBe(PROJECT_QUOTA_LIMIT_BYTES - expectedUsedBytes);

      // 4. Verify default admin list shows all 4 records (including historical v2.1), while enterpriseType filters isolate strictly
      const fetchAdminJson = async <T>(pathAndQuery: string): Promise<T> => {
        const res = await app.fetch(
          new Request(`https://form.sensor-cloud.org${pathAndQuery}`, {
            headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
          }),
          harness.env,
        );
        expect(res.status).toBe(200);
        return (await res.json()) as T;
      };

      const allList = await fetchAdminJson<AdminSubmissionsListResponse>(
        '/admin/api/v1/submissions?status=active',
      );
      expect(allList.items.map((r) => r.seq)).toEqual([
        partCreated.seq,
        wholeCreated.seq,
        2,
        1,
      ]);

      const wholeOnlyList = await fetchAdminJson<AdminSubmissionsListResponse>(
        '/admin/api/v1/submissions?status=active&enterpriseType=whole',
      );
      expect(wholeOnlyList.items.map((r) => r.seq)).toEqual([wholeCreated.seq]);
      expect(wholeOnlyList.items[0]!.answers.enterprise).toBe('上海联影智造医疗装备股份有限公司');

      const partOnlyList = await fetchAdminJson<AdminSubmissionsListResponse>(
        '/admin/api/v1/submissions?status=active&enterpriseType=part',
      );
      expect(partOnlyList.items.map((r) => r.seq)).toEqual([partCreated.seq]);
      expect(partOnlyList.items[0]!.answers.enterprise).toBe('上海奕瑞光电子科技股份有限公司');

      // 5. Verify end-to-end formal workbook exports (exportWholeSideExcel & exportPartSideExcel) never mix legacy demo records
      const authedFetchImpl: typeof fetch = async (input, init) => {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const absUrl = new URL(rawUrl, 'https://form.sensor-cloud.org').href;
        const headers = new Headers(init?.headers);
        headers.set('Cf-Access-Jwt-Assertion', adminJwt);
        return app.fetch(new Request(absUrl, { ...init, headers }), harness.env);
      };

      const exportedFiles = new Map<string, Uint8Array>();
      const captureDownload = (bytes: Uint8Array, fileName: string) => {
        exportedFiles.set(fileName, bytes);
      };

      const wholeExportMeta = await exportWholeSideExcel({
        fetchImpl: authedFetchImpl,
        downloadImpl: captureDownload,
        originUrl: 'https://form.sensor-cloud.org',
      });
      expect(wholeExportMeta.fileName).toBe(WHOLE_EXCEL_FILENAME);
      expect(wholeExportMeta.submissionCount).toBe(1);
      expect(wholeExportMeta.rowCount).toBe(2); // 1 main whole row + 1 subform row
      expect(wholeExportMeta.attachmentCount).toBe(1);

      const partExportMeta = await exportPartSideExcel({
        fetchImpl: authedFetchImpl,
        downloadImpl: captureDownload,
        originUrl: 'https://form.sensor-cloud.org',
      });
      expect(partExportMeta.fileName).toBe(PART_EXCEL_FILENAME);
      expect(partExportMeta.submissionCount).toBe(1);
      expect(partExportMeta.rowCount).toBe(1);
      expect(partExportMeta.attachmentCount).toBe(1);

      // Also verify defensive model-level isolation when mixed allList.items (containing legacy rows 1 & 2) are passed directly
      const directWholeBytes = await generateMedicalSideXlsxBytes(
        'whole',
        allList.items,
        'https://form.sensor-cloud.org',
      );
      const directPartBytes = await generateMedicalSideXlsxBytes(
        'part',
        allList.items,
        'https://form.sensor-cloud.org',
      );

      for (const [label, xlsxBytes, requiredMarkers, forbiddenStrings] of [
        [
          'whole-export',
          exportedFiles.get(WHOLE_EXCEL_FILENAME)!,
          [wholeCreated.receipt, '陈明哲', '双C形臂血管造影X射线机', '联影高端血管造影整机证明材料.zip'],
          [
            'F261215-OLDV21A001',
            'F261215-OLDV21A002',
            '北京旧版精密仪器演示企业一号',
            '旧版仪器仪表征集资质附件_15MB.pdf',
            partCreated.receipt,
            '周怀宇',
            '超高速低剂量CMOS平板探测器',
            '奕瑞平板探测器部件证明材料.zip',
          ],
        ],
        [
          'part-export',
          exportedFiles.get(PART_EXCEL_FILENAME)!,
          [partCreated.receipt, '周怀宇', '超高速低剂量CMOS平板探测器', '奕瑞平板探测器部件证明材料.zip'],
          [
            'F261215-OLDV21A001',
            'F261215-OLDV21A002',
            '北京旧版精密仪器演示企业一号',
            '旧版仪器仪表征集资质附件_15MB.pdf',
            wholeCreated.receipt,
            '陈明哲',
            '奕瑞 Pluto 0909X：150μm',
            '联影高端血管造影整机证明材料.zip',
          ],
        ],
        [
          'whole-direct-mixed',
          directWholeBytes,
          [wholeCreated.receipt, '陈明哲', '双C形臂血管造影X射线机', '联影高端血管造影整机证明材料.zip'],
          [
            'F261215-OLDV21A001',
            'F261215-OLDV21A002',
            '北京旧版精密仪器演示企业一号',
            '旧版仪器仪表征集资质附件_15MB.pdf',
            partCreated.receipt,
          ],
        ],
        [
          'part-direct-mixed',
          directPartBytes,
          [partCreated.receipt, '周怀宇', '超高速低剂量CMOS平板探测器', '奕瑞平板探测器部件证明材料.zip'],
          [
            'F261215-OLDV21A001',
            'F261215-OLDV21A002',
            '北京旧版精密仪器演示企业一号',
            '旧版仪器仪表征集资质附件_15MB.pdf',
            wholeCreated.receipt,
          ],
        ],
      ] as const) {
        expect(xlsxBytes, label).toBeDefined();
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(
          xlsxBytes.buffer.slice(
            xlsxBytes.byteOffset,
            xlsxBytes.byteOffset + xlsxBytes.byteLength,
          ) as ArrayBuffer,
        );

        const allCellTexts: string[] = [];
        for (const ws of wb.worksheets) {
          ws.eachRow((row) => {
            row.eachCell((cell) => {
              const val = cell.value;
              allCellTexts.push(
                typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? ''),
              );
            });
          });
        }
        const joinedWorkbookText = allCellTexts.join('\n');
        for (const marker of requiredMarkers) {
          expect(joinedWorkbookText).toContain(marker);
        }
        for (const forbidden of forbiddenStrings) {
          expect(joinedWorkbookText).not.toContain(forbidden);
        }
      }

      console.info(
        `[Benchmark 3] Legacy+Medical quota usedBytes=${overview.usedBytes}B (15MB shared legacy counted once + 120KB whole ZIP + 80KB part ZIP); list all=${allList.items.length}, whole=${wholeOnlyList.items.length}, part=${partOnlyList.items.length}`,
      );
    } finally {
      upgradedDb.close();
    }
  });
});
