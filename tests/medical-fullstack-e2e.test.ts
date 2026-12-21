import * as ExcelJSNamespace from 'exceljs';
import { unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AdminOverviewResponse,
  AdminSubmissionsListResponse,
  MedicalCategory,
  PartSubmissionAnswers,
  SubmitReceiptResponse,
  TechnicalFields,
  UploadedFileRef,
  WholeSubformItem,
  WholeSubmissionAnswers,
} from '../shared/schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FORM_TEMPLATE,
  MEDICAL_TEMPLATE_VERSION,
  PROJECT_QUOTA_LIMIT_BYTES,
} from '../shared/template';
import { generateMedicalSideXlsxBytes } from '../src/admin/exporters';
import {
  ATTACHMENT_SHEET_NAME,
  MEDICAL_ATTACHMENT_COLUMNS,
  PART_SUMMARY_COLUMNS,
  SUMMARY_SHEET_NAME,
  WHOLE_SUMMARY_COLUMNS,
} from '../src/admin/utils/export-core';
import { createApp, scheduled } from '../worker/src/index';
import { cleanupOrphanFiles } from '../worker/src/routes/admin';
import type { AppExecutionContext, AppScheduledController } from '../worker/src/types';
import { createTestHarness, type TestHarnessContext } from './helpers/mock-cf-env';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

const ORIGIN = 'https://form.sensor-cloud.org';
const SLUG = FORM_TEMPLATE.defaultSlug; // 'instrument-survey-2026'

function makeMixedEvidenceZipBytes(): {
  zipBytes: Uint8Array;
  innerFiles: Record<string, Uint8Array>;
} {
  const pdfBytes = new TextEncoder().encode(
    '%PDF-1.7\n1 0 obj\n<< /Title (企业甲-国家药监局医疗器械注册证) >>\nendobj\n%%EOF\n',
  );
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  ]);
  const docxBytes = zipSync({
    '[Content_Types].xml': new TextEncoder().encode(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    ),
    'word/document.xml': new TextEncoder().encode(
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>企业甲双C血管造影机临床与台架测试说明</w:t></w:r></w:p></w:body></w:document>',
    ),
  });

  const innerFiles: Record<string, Uint8Array> = {
    '01_注册备案证明/医疗器械注册证.pdf': pdfBytes,
    '02_实测截图/空间分辨率实测图.png': pngBytes,
    '03_技术说明/核心指标对标验证报告.docx': docxBytes,
  };

  return {
    zipBytes: zipSync(innerFiles),
    innerFiles,
  };
}

function buildTechBlock(
  techItem: string,
  indicator: string,
  intl: string,
  domestic: string,
  goal2030: string,
  goal2035: string,
  evidence = '',
): TechnicalFields {
  return {
    techItem,
    indicator,
    intl,
    domestic,
    goal2030,
    goal2035,
    evidence,
  };
}

function readRowStrings(ws: ExcelJSNamespace.Worksheet, rowNumber: number): string[] {
  const row = ws.getRow(rowNumber);
  const out: string[] = [];
  for (let col = 1; col <= ws.columnCount; col += 1) {
    const val = row.getCell(col).value;
    if (val && typeof val === 'object' && 'text' in val) {
      out.push(String((val as { text: unknown }).text ?? ''));
    } else {
      out.push(val === null || val === undefined ? '' : String(val));
    }
  }
  return out;
}

describe('Batch 3-D: 高端医疗装备产品征集 全栈端到端闭环验收套件 (Full-Stack E2E)', () => {
  let harness: TestHarnessContext;
  const app = createApp();

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function uploadEvidenceZip(
    zipBytes: Uint8Array,
    fileName = '企业甲-双C血管造影机证明材料.zip',
  ): Promise<UploadedFileRef> {
    const res = await app.fetch(
      new Request(`${ORIGIN}/api/v1/files`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(zipBytes.byteLength),
          'X-Form-Slug': SLUG,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': encodeURIComponent(fileName),
        },
        body: zipBytes,
      }),
      harness.env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as UploadedFileRef;
  }

  async function submitForm(
    answers: WholeSubmissionAnswers | PartSubmissionAnswers,
    fileIds: string[] = [],
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<Response> {
    return app.fetch(
      new Request(`${ORIGIN}/api/v1/form/${SLUG}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          answers,
          files: fileIds.map((fileId) => ({
            fileId,
            fieldId: EVIDENCE_ZIP_FIELD_ID,
          })),
        }),
      }),
      harness.env,
    );
  }

  it('keeps Chinese and numeric script ranges through submission, storage and Excel export', async () => {
    const fields = buildTechBlock('传感器', '  P额定\r\n10-6 ', '参照', '国内', '2030', '2035');
    const response = await submitForm({
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole', enterprise: '企业甲', contactName: '王主任', phone: '13800138001',
      productName: '=CO2', productType: '创新产品', whole: fields,
      subforms: [{ category: '关键零部件', ...fields }],
      scripts: {
        productName: [[3, 4, 'sub']],
        'whole.indicator': [[3, 5, 'sub'], [9, 11, 'sup']],
        'subforms.0.techItem': [[1, 3, 'sup']],
      },
    });
    expect(response.status).toBe(201);
    const list = await app.fetch(
      new Request(ORIGIN + '/admin/api/v1/submissions?enterpriseType=whole', {
        headers: { 'Cf-Access-Jwt-Assertion': await harness.signAdminToken() },
      }), harness.env);
    const { items } = await list.json() as AdminSubmissionsListResponse;
    expect(items[0].answers.scripts).toEqual({
      productName: [[3, 4, 'sub']],
      'whole.indicator': [[1, 3, 'sub'], [6, 8, 'sup']],
      'subforms.0.techItem': [[1, 3, 'sup']],
    });
    const bytes = await generateMedicalSideXlsxBytes('whole', items, ORIGIN);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(bytes).buffer);
    const sheet = book.worksheets[0];
    expect(sheet.getCell('G2').text).toBe("'=CO2");
    expect(sheet.getCell('G2').numFmt).toBe('@');
    expect(sheet.getCell('G2').value).toEqual(sheet.getCell('G3').value);
    expect(sheet.getCell('K2').value).toEqual({ richText: [
      { text: 'P' }, { text: '额定', font: { vertAlign: 'subscript' } },
      { text: '\n10' }, { text: '-6', font: { vertAlign: 'superscript' } },
    ] });
    expect(sheet.getCell('J3').value).toEqual({ richText: [
      { text: '传' }, { text: '感器', font: { vertAlign: 'superscript' } },
    ] });
    expect(sheet.getCell('K3').value).toBe('P额定\n10-6');
  });

  it('1. “企业甲”全栈 API -> D1/R2 -> 管理端鉴权查询 -> 双工作簿真实导出与 ExcelJS 二进制重读闭环', async () => {
    // Step 1: 通过真实 POST /api/v1/files 上传混合格式（.pdf / .png / .docx）真实 .zip 证明材料
    const { zipBytes, innerFiles } = makeMixedEvidenceZipBytes();
    const uploadedZip = await uploadEvidenceZip(zipBytes, '企业甲-双C血管造影机证明材料.zip');
    expect(uploadedZip).toMatchObject({
      fieldId: EVIDENCE_ZIP_FIELD_ID,
      originalName: '企业甲-双C血管造影机证明材料.zip',
      mimeType: 'application/zip',
      sizeBytes: zipBytes.byteLength,
    });

    // Step 2: 企业甲依次提交 整机 A（含平板探测器、球管两项关键零部件配套 + ZIP）、整机 B（无配套无附件）、独立部件 C（必填配套整机无附件）
    const subformsWholeA: WholeSubformItem[] = [
      {
        category: '关键零部件' satisfies MedicalCategory,
        ...buildTechBlock(
          '平板探测器',
          '有效采集面积\n最大帧速率\n像素尺寸',
          '美国 Varex PaxScan 3030X（已备案）：\n有效采集面积 ≥ 298mm×298mm\n最大帧速率 ≥ 30fps\n像素尺寸 ≤ 194μm',
          '上海奕瑞科技 Pluto 0909X：\n有效采集面积 ≥ 300mm×300mm\n最大帧速率 ≥ 60fps\n像素尺寸 ≤ 150μm',
          '有效采集面积 ≥ 300mm×400mm\n最大帧速率 ≥ 60fps\n像素尺寸 ≤ 120μm',
          '有效采集面积 ≥ 400mm×400mm\n最大帧速率 ≥ 90fps\n像素尺寸 ≤ 100μm',
          '详见压缩包探测器检测报告',
        ),
      },
      {
        category: '关键零部件' satisfies MedicalCategory,
        ...buildTechBlock(
          '球管',
          '阳极热容量\n最大连续散热率\n焦点尺寸',
          '荷兰飞利浦医疗 MRC 200 0407（已备案）：\n阳极热容量 2.4 MHU\n散热率 3900 W\n小焦点 0.4mm',
          '昆山医源医疗液态金属轴承球管样机：\n阳极热容量 2.0 MHU\n散热率 3200 W\n小焦点 0.5mm',
          '阳极热容量 ≥ 2.5 MHU\n散热率 ≥ 4000 W\n小焦点 ≤ 0.4mm',
          '阳极热容量 ≥ 3.2 MHU\n散热率 ≥ 5000 W\n小焦点 ≤ 0.3mm',
          '详见压缩包球管寿命试验记录',
        ),
      },
    ];

    const wholeAPayload: WholeSubmissionAnswers = {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '企业甲',
      contactName: '王主任',
      phone: '13800138001',
      productName: '双C形臂血管造影X射线机',
      productType: '短板产品',
      whole: buildTechBlock(
        '双C形臂血管造影X射线机',
        '空间分辨率\n动态范围\n图像采集速率',
        '德国西门子医疗 ARTIS icono biplane（已备案）：\n空间分辨率 5.0 lp/mm\n动态范围 16 bit\n图像采集速率 30 fps',
        '国内单C形臂 DSA 已量产，双C形臂工程样机：\n空间分辨率 3.5 lp/mm\n动态范围 16 bit\n图像采集速率 30 fps',
        '空间分辨率 ≥ 4.8 lp/mm\n动态范围 ≥ 16 bit\n图像采集速率 ≥ 30 fps',
        '空间分辨率 ≥ 5.5 lp/mm\n动态范围 ≥ 18 bit\n图像采集速率 ≥ 60 fps',
        '随附件压缩包提交注册证、实测截图与对标报告',
      ),
      subforms: subformsWholeA,
    };

    const wholeBPayload: WholeSubmissionAnswers = {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '企业甲',
      contactName: '王主任',
      phone: '13800138001',
      productName: '光子计数能谱CT系统',
      productType: '创新产品',
      whole: buildTechBlock(
        '碲锌镉光子计数能谱CT整机',
        '极限空间分辨率\n能谱通道数\n机架旋转时间',
        '德国西门子医疗 NAEOTOM Alpha（已备案）：\n极限空间分辨率 0.11 mm\n能谱通道 4 档\n旋转时间 0.25 s',
        '国内处于临床前科研样机验证阶段：\n极限空间分辨率 0.20 mm\n能谱通道 2 档\n旋转时间 0.28 s',
        '极限空间分辨率 ≤ 0.12 mm\n能谱通道 ≥ 4 档\n旋转时间 ≤ 0.25 s',
        '极限空间分辨率 ≤ 0.10 mm\n能谱通道 ≥ 6 档\n旋转时间 ≤ 0.22 s',
        '',
      ),
      subforms: [],
    };

    const partCPayload: PartSubmissionAnswers = {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part',
      enterprise: '企业甲',
      contactName: '王主任',
      phone: '13800138001',
      productName: '高频高压X射线发生器模块',
      category: '关键零部件',
      supportingMachine: '双C形臂血管造影X射线机及高端移动介入C臂',
      part: buildTechBlock(
        '100kW高频逆变高压发生器',
        '额定输出功率\n管电压纹波率\n最短曝光脉宽',
        '加拿大 CPI Indico IQ 系列（已备案）：\n额定功率 100 kW\n电压纹波 < 1%\n最短脉宽 1 ms',
        '企业甲自研一代产品：\n额定功率 80 kW\n电压纹波 < 1.5%\n最短脉宽 2 ms',
        '额定功率 ≥ 100 kW\n电压纹波 < 1%\n最短脉宽 ≤ 1 ms',
        '额定功率 ≥ 120 kW\n电压纹波 < 0.5%\n最短脉宽 ≤ 0.5 ms',
        '',
      ),
    };

    const resA = await submitForm(wholeAPayload, [uploadedZip.fileId]);
    expect(resA.status).toBe(201);
    const receiptA = (await resA.json()) as SubmitReceiptResponse;
    expect(receiptA.seq).toBe(1);

    const resB = await submitForm(wholeBPayload, []);
    expect(resB.status).toBe(201);
    const receiptB = (await resB.json()) as SubmitReceiptResponse;
    expect(receiptB.seq).toBe(2);

    const resC = await submitForm(partCPayload, []);
    expect(resC.status).toBe(201);
    const receiptC = (await resC.json()) as SubmitReceiptResponse;
    expect(receiptC.seq).toBe(3);

    // Step 3: 使用合法 RS256 管理员 Access JWT 请求 overview 与 submissions?enterpriseType=whole|part|all
    const adminJwt = await harness.signAdminToken();
    const adminHeaders = {
      'Cf-Access-Jwt-Assertion': adminJwt,
    };

    const overviewRes = await app.fetch(
      new Request(`${ORIGIN}/admin/api/v1/overview`, { headers: adminHeaders }),
      harness.env,
    );
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as AdminOverviewResponse;
    expect(overview.totalActive).toBe(3);
    expect(overview.totalDeleted).toBe(0);
    expect(overview.usedBytes).toBe(zipBytes.byteLength);
    expect(overview.reservedBytes).toBe(0);
    expect(overview.totalFileBytes).toBe(zipBytes.byteLength);
    expect(overview.quotaLimitBytes).toBe(PROJECT_QUOTA_LIMIT_BYTES);
    expect(overview.remainingBytes).toBe(PROJECT_QUOTA_LIMIT_BYTES - zipBytes.byteLength);

    const [wholeListRes, partListRes, allListRes] = await Promise.all([
      app.fetch(
        new Request(`${ORIGIN}/admin/api/v1/submissions?enterpriseType=whole`, {
          headers: adminHeaders,
        }),
        harness.env,
      ),
      app.fetch(
        new Request(`${ORIGIN}/admin/api/v1/submissions?enterpriseType=part`, {
          headers: adminHeaders,
        }),
        harness.env,
      ),
      app.fetch(
        new Request(`${ORIGIN}/admin/api/v1/submissions?enterpriseType=all`, {
          headers: adminHeaders,
        }),
        harness.env,
      ),
    ]);
    expect(wholeListRes.status).toBe(200);
    expect(partListRes.status).toBe(200);
    expect(allListRes.status).toBe(200);

    const wholeList = (await wholeListRes.json()) as AdminSubmissionsListResponse;
    const partList = (await partListRes.json()) as AdminSubmissionsListResponse;
    const allList = (await allListRes.json()) as AdminSubmissionsListResponse;

    expect(wholeList.items.map((r) => r.seq)).toEqual([2, 1]);
    expect(partList.items.map((r) => r.seq)).toEqual([3]);
    expect(allList.items.map((r) => r.seq)).toEqual([3, 2, 1]);

    // Step 4: 将管理接口返回的真实 items 传入 generateMedicalSideXlsxBytes 并用 ExcelJS 二进制重读
    const [wholeXlsxBytes, partXlsxBytes] = await Promise.all([
      generateMedicalSideXlsxBytes('whole', wholeList.items, ORIGIN),
      generateMedicalSideXlsxBytes('part', partList.items, ORIGIN),
    ]);

    // 4A. 重读整机侧工作簿
    const wholeWb = new ExcelJS.Workbook();
    await wholeWb.xlsx.load(wholeXlsxBytes.buffer.slice(
      wholeXlsxBytes.byteOffset,
      wholeXlsxBytes.byteOffset + wholeXlsxBytes.byteLength,
    ) as ArrayBuffer);

    const wholeSummaryWs = wholeWb.getWorksheet(SUMMARY_SHEET_NAME)!;
    const wholeAttachWs = wholeWb.getWorksheet(ATTACHMENT_SHEET_NAME)!;
    expect(wholeSummaryWs).toBeDefined();
    expect(wholeAttachWs).toBeDefined();

    expect(readRowStrings(wholeSummaryWs, 1)).toEqual([...WHOLE_SUMMARY_COLUMNS]);
    expect(wholeSummaryWs.model.merges ?? []).toHaveLength(0);

    // 不含表头严格 4 行：整机 A 占 3 行（同编号 1、同回执号），整机 B 占 1 行（编号 2），企业名称全部为“企业甲”
    expect(wholeSummaryWs.rowCount - 1).toBe(4);
    const wholeDataRows = [2, 3, 4, 5].map((r) => readRowStrings(wholeSummaryWs, r));

    // Col 1: 提交编号, Col 2: 回执号, Col 4: 企业名称, Col 7: 产品名称, Col 9: 所属环节, Col 10: 主要产品/技术
    expect(wholeDataRows.map((cols) => Number(cols[0]))).toEqual([1, 1, 1, 2]);
    expect(wholeDataRows.map((cols) => cols[1])).toEqual([
      receiptA.receipt,
      receiptA.receipt,
      receiptA.receipt,
      receiptB.receipt,
    ]);
    expect(wholeDataRows.map((cols) => cols[3])).toEqual([
      '企业甲',
      '企业甲',
      '企业甲',
      '企业甲',
    ]);
    expect(wholeDataRows.map((cols) => cols[8])).toEqual([
      '整机',
      '关键零部件',
      '关键零部件',
      '整机',
    ]);
    expect(wholeDataRows.map((cols) => cols[9])).toEqual([
      '双C形臂血管造影X射线机',
      '平板探测器',
      '球管',
      '碲锌镉光子计数能谱CT整机',
    ]);

    // 整机侧 附件索引 严格 1 行（不含表头），且按超链接路径可 200 原样下载回混合 ZIP 字节
    expect(readRowStrings(wholeAttachWs, 1)).toEqual([...MEDICAL_ATTACHMENT_COLUMNS]);
    expect(wholeAttachWs.rowCount - 1).toBe(1);

    const attRow2 = wholeAttachWs.getRow(2);
    expect(attRow2.getCell(1).value).toBe(1);
    expect(attRow2.getCell(2).value).toBe(receiptA.receipt);
    expect(attRow2.getCell(3).value).toBe('企业甲');
    expect(attRow2.getCell(4).value).toBe('双C形臂血管造影X射线机');

    const linkCellValue = attRow2.getCell(5).value as { text: string; hyperlink: string };
    expect(linkCellValue.text).toBe('企业甲-双C血管造影机证明材料.zip');
    expect(linkCellValue.hyperlink).toBe(
      `${ORIGIN}/admin/api/v1/files/${uploadedZip.fileId}?download=1`,
    );
    expect(attRow2.getCell(8).value).toBe(linkCellValue.hyperlink);

    // 按工作簿中的真实超链接请求管理端下载接口，核验二进制逐字节一致且内部 3 份混合格式文件完好
    const downloadRes = await app.fetch(
      new Request(linkCellValue.hyperlink, {
        method: 'GET',
        headers: adminHeaders,
      }),
      harness.env,
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(downloadRes.headers.get('Cache-Control')).toBe('private, no-store');

    const downloadedZipBytes = new Uint8Array(await downloadRes.arrayBuffer());
    expect(downloadedZipBytes).toEqual(zipBytes);

    const unzippedEntries = unzipSync(downloadedZipBytes);
    expect(Object.keys(unzippedEntries).sort()).toEqual(Object.keys(innerFiles).sort());
    for (const [entryPath, expectedContent] of Object.entries(innerFiles)) {
      expect(unzippedEntries[entryPath]).toEqual(expectedContent);
    }

    // 4B. 重读部件侧工作簿：数据汇总严格 1 行（仅独立部件 C，绝未混入整机 A 的配套部件），附件索引严格 0 行
    const partWb = new ExcelJS.Workbook();
    await partWb.xlsx.load(partXlsxBytes.buffer.slice(
      partXlsxBytes.byteOffset,
      partXlsxBytes.byteOffset + partXlsxBytes.byteLength,
    ) as ArrayBuffer);

    const partSummaryWs = partWb.getWorksheet(SUMMARY_SHEET_NAME)!;
    const partAttachWs = partWb.getWorksheet(ATTACHMENT_SHEET_NAME)!;
    expect(partSummaryWs).toBeDefined();
    expect(partAttachWs).toBeDefined();

    expect(readRowStrings(partSummaryWs, 1)).toEqual([...PART_SUMMARY_COLUMNS]);
    expect(partSummaryWs.rowCount - 1).toBe(1);

    const partRow2 = readRowStrings(partSummaryWs, 2);
    expect(Number(partRow2[0])).toBe(3);
    expect(partRow2[1]).toBe(receiptC.receipt);
    expect(partRow2[3]).toBe('企业甲');
    expect(partRow2[6]).toBe('高频高压X射线发生器模块');
    expect(partRow2[7]).toBe('关键零部件');
    expect(partRow2[8]).toBe('双C形臂血管造影X射线机及高端移动介入C臂');
    expect(partRow2[9]).toBe('100kW高频逆变高压发生器');

    expect(readRowStrings(partAttachWs, 1)).toEqual([...MEDICAL_ATTACHMENT_COLUMNS]);
    expect(partAttachWs.rowCount - 1).toBe(0);
  });

  it('2. 孤儿清理与表单提交并发竞争互斥核验（cleanup 先行锁定/删除 -> submit 422 零脏行；submit 先绑定 -> 回收站软删 + cleanup + scheduled 均不误删，恢复后完好可下载）', async () => {
    const adminJwt = await harness.signAdminToken();
    const adminAuthHeaders = {
      'Cf-Access-Jwt-Assertion': adminJwt,
      Origin: ORIGIN,
      'Content-Type': 'application/json',
    };

    const samplePayload: PartSubmissionAnswers = {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part',
      enterprise: '苏州精密医疗核心部件有限公司',
      contactName: '李工',
      phone: '13900139000',
      productName: 'CT滑环高速光传输模块',
      category: '关键零部件',
      supportingMachine: '256排及以上超高端螺旋CT',
      part: buildTechBlock(
        '非接触式高速旋转光传输滑环',
        '单通道传输速率\n误码率\n设计寿命',
        '德国 Schleifring 医疗滑环（已备案）：\n速率 10 Gbps\n误码率 < 10^-12\n寿命 ≥ 5000 万转',
        '苏州精密样机：\n速率 8 Gbps\n误码率 < 10^-11\n寿命 ≥ 3000 万转',
        '速率 ≥ 12 Gbps\n误码率 < 10^-12\n寿命 ≥ 6000 万转',
        '速率 ≥ 25 Gbps\n误码率 < 10^-13\n寿命 ≥ 1 亿转',
        '',
      ),
    };

    // =========================================================================
    // 分支 A：cleanupOrphanFiles 先行锁定（status='deleting'）及完成删除 -> submit 必返 422 且零脏行
    // =========================================================================
    const { zipBytes: orphanZipBytes } = makeMixedEvidenceZipBytes();
    const orphanUploaded = await uploadEvidenceZip(orphanZipBytes, '超24小时未绑定孤儿包.zip');
    const nowSec = Math.floor(Date.now() / 1000);

    // 将 uploaded_at 拨回 now - 86_405 秒（刚超过 24 小时 = 86_400 秒阈值）
    await harness.d1
      .prepare('UPDATE files SET uploaded_at = ?1 WHERE file_id = ?2')
      .bind(nowSec - 86_405, orphanUploaded.fileId)
      .run();

    // A-1: 模拟 R2 删除暂停（cleanup 已将记录原子锁定为 status = 'deleting'，尚未从 D1 物理移除）
    harness.r2.setFailOnDelete(true);
    const lockStepResult = await cleanupOrphanFiles(harness.env, nowSec);
    expect(lockStepResult).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      failedCount: 1,
    });

    const lockedStatus = await harness.d1
      .prepare('SELECT status FROM files WHERE file_id = ?1')
      .bind(orphanUploaded.fileId)
      .first<string>('status');
    expect(lockedStatus).toBe('deleting');

    // 此时迟到的 submit 尝试绑定该处于 'deleting' 状态的文件 -> 必须 422 ATTACHMENT_INVALID 且 submissions 0 行
    const lateSubmitWhileDeleting = await submitForm(samplePayload, [orphanUploaded.fileId]);
    expect(lateSubmitWhileDeleting.status).toBe(422);
    expect(await lateSubmitWhileDeleting.json()).toEqual({
      code: 'ATTACHMENT_INVALID',
      error: '错误：所提交的附件不存在或字段不匹配，请重新上传后再试',
    });
    expect(
      await harness.d1.prepare('SELECT COUNT(*) AS cnt FROM submissions').first<number>('cnt'),
    ).toBe(0);

    // A-2: R2 恢复正常后再次运行 cleanup 完成物理删除 -> 随后 submit 依然返回 422 且 submissions 0 行
    harness.r2.setFailOnDelete(false);
    const finishDeleteResult = await cleanupOrphanFiles(harness.env, nowSec);
    expect(finishDeleteResult).toEqual({
      deletedCount: 1,
      freedBytes: orphanZipBytes.byteLength,
      failedCount: 0,
    });
    expect(harness.r2.store.size).toBe(0);

    const lateSubmitAfterDeleted = await submitForm(samplePayload, [orphanUploaded.fileId]);
    expect(lateSubmitAfterDeleted.status).toBe(422);
    expect(
      await harness.d1.prepare('SELECT COUNT(*) AS cnt FROM submissions').first<number>('cnt'),
    ).toBe(0);
    expect(
      await harness.d1
        .prepare('SELECT COUNT(*) AS cnt FROM submission_files')
        .first<number>('cnt'),
    ).toBe(0);

    // =========================================================================
    // 分支 B：submit 先行绑定成功 -> 即使移入回收站（status='deleted'）且文件超 24 小时，
    //         cleanupOrphanFiles 与 scheduled() 定时任务均绝不误删，恢复后附件完好可下载
    // =========================================================================
    const { zipBytes: boundZipBytes } = makeMixedEvidenceZipBytes();
    const boundUploaded = await uploadEvidenceZip(boundZipBytes, '已绑定受保护证明材料.zip');

    // 将 uploaded_at 同样拨回 now - 86_405 秒（刚超 24 小时）
    await harness.d1
      .prepare('UPDATE files SET uploaded_at = ?1 WHERE file_id = ?2')
      .bind(nowSec - 86_405, boundUploaded.fileId)
      .run();

    // submit 先行成功绑定该附件
    const boundSubmitRes = await submitForm(samplePayload, [boundUploaded.fileId]);
    expect(boundSubmitRes.status).toBe(201);
    const boundReceipt = (await boundSubmitRes.json()) as SubmitReceiptResponse;
    expect(boundReceipt.seq).toBe(1);

    // 管理员将该答卷移入回收站（status = 'deleted'）
    const softDeleteRes = await app.fetch(
      new Request(`${ORIGIN}/admin/api/v1/submissions/status`, {
        method: 'POST',
        headers: adminAuthHeaders,
        body: JSON.stringify({ seqs: [boundReceipt.seq], status: 'deleted' }),
      }),
      harness.env,
    );
    expect(softDeleteRes.status).toBe(200);
    expect(await softDeleteRes.json()).toEqual({
      status: 'deleted',
      updatedCount: 1,
    });

    // 连续触发直接 cleanupOrphanFiles、管理端 POST /files/cleanup-orphans 以及 Cron scheduled()
    const directCleanupRes = await cleanupOrphanFiles(harness.env, nowSec + 10);
    expect(directCleanupRes).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      failedCount: 0,
    });

    const apiCleanupRes = await app.fetch(
      new Request(`${ORIGIN}/admin/api/v1/files/cleanup-orphans`, {
        method: 'POST',
        headers: adminAuthHeaders,
      }),
      harness.env,
    );
    expect(apiCleanupRes.status).toBe(200);
    expect(await apiCleanupRes.json()).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      failedCount: 0,
    });

    const waitUntilPromises: Promise<unknown>[] = [];
    const mockController: AppScheduledController = {
      scheduledTime: (nowSec + 60) * 1000,
      cron: '0 * * * *',
      noRetry() {},
    };
    const mockCtx: AppExecutionContext = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    };
    await scheduled(mockController, harness.env, mockCtx);
    await Promise.all(waitUntilPromises);

    // 验证 R2 对象与 D1 files 记录均完好无损（status 仍为 'ready'）
    const survivedRow = await harness.d1
      .prepare('SELECT status, size_bytes FROM files WHERE file_id = ?1')
      .bind(boundUploaded.fileId)
      .first<{ status: string; size_bytes: number }>();
    expect(survivedRow).toEqual({
      status: 'ready',
      size_bytes: boundZipBytes.byteLength,
    });
    expect(harness.r2.store.size).toBe(1);

    // 从回收站恢复该答卷（status = 'active'），验证管理员仍可 200 原样下载完整 ZIP 字节
    const restoreRes = await app.fetch(
      new Request(`${ORIGIN}/admin/api/v1/submissions/status`, {
        method: 'POST',
        headers: adminAuthHeaders,
        body: JSON.stringify({ seqs: [boundReceipt.seq], status: 'active' }),
      }),
      harness.env,
    );
    expect(restoreRes.status).toBe(200);
    expect(await restoreRes.json()).toEqual({
      status: 'active',
      updatedCount: 1,
    });

    const downloadAfterRestore = await app.fetch(
      new Request(`${ORIGIN}/admin/api/v1/files/${boundUploaded.fileId}?download=1`, {
        method: 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': adminJwt },
      }),
      harness.env,
    );
    expect(downloadAfterRestore.status).toBe(200);
    const restoredBytes = new Uint8Array(await downloadAfterRestore.arrayBuffer());
    expect(restoredBytes).toEqual(boundZipBytes);
  });
});
