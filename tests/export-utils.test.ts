import * as ExcelJSNamespace from 'exceljs';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import type { AdminSubmissionRow, AdminSubmissionsListResponse } from '../shared/schema-types';
import { FORM_TEMPLATE } from '../shared/template';
import { validateSubmissionPayload } from '../shared/validator';
import {
  exportAttachmentsZipVolumes,
  exportPartSideExcel,
  exportWholeSideExcel,
  fetchAllMatchingSubmissions,
  generateMedicalSideXlsxBytes,
} from '../src/admin/exporters';
import {
  ATTACHMENT_SHEET_NAME,
  MEDICAL_ATTACHMENT_COLUMNS,
  MEDICAL_TECH_COLUMNS,
  PART_EXCEL_FILENAME,
  PART_SUMMARY_COLUMNS,
  SUMMARY_SHEET_NAME,
  WHOLE_EXCEL_FILENAME,
  WHOLE_SUMMARY_COLUMNS,
  ZIP_MAX_VOLUME_BYTES,
  buildMedicalWorkbookModel,
  buildMedicalZipArchiveEntries,
  buildPartWorkbookModel,
  buildWholeWorkbookModel,
  createPassThroughZipBytes,
  planZipVolumes,
  sanitizeArchiveSegment,
  sanitizeExcelText,
} from '../src/admin/utils/export-core';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

function readRowHeaders(ws: ExcelJSNamespace.Worksheet): string[] {
  const row1 = ws.getRow(1);
  const headers: string[] = [];
  for (let col = 1; col <= row1.cellCount; col += 1) {
    headers.push(String(row1.getCell(col).value ?? ''));
  }
  return headers;
}

function getDataRowCount(ws: ExcelJSNamespace.Worksheet): number {
  return Math.max(0, ws.rowCount - 1);
}

function buildValidatedAnswers(
  rawAnswers: Record<string, unknown>,
  files: { fileId: string; fieldId: string }[] = [],
): Record<string, unknown> {
  const result = validateSubmissionPayload(FORM_TEMPLATE, {
    answers: rawAnswers,
    files,
  });
  if (!result.success) {
    throw new Error(`Unexpected validation failure: ${JSON.stringify(result.fieldErrors)}`);
  }
  const normalized = result.data.answers as unknown as Record<string, unknown>;
  expect('enterpriseName' in normalized).toBe(false);
  expect(typeof normalized.enterprise).toBe('string');
  return normalized;
}

describe('Batch 1-E & 3-A: 高端医疗装备产品征集 — 真实校验入库载荷双独立工作簿与原包分卷导出', () => {
  it('locks exact filenames, sheet names, and verbatim Row-2 7 technical headers with line breaks', () => {
    expect(WHOLE_EXCEL_FILENAME).toBe('高端医疗装备产品征集表-整机侧.xlsx');
    expect(PART_EXCEL_FILENAME).toBe('高端医疗装备产品征集表-部件侧.xlsx');
    expect(SUMMARY_SHEET_NAME).toBe('数据汇总');
    expect(ATTACHMENT_SHEET_NAME).toBe('附件索引');

    expect(MEDICAL_TECH_COLUMNS).toEqual([
      '主要产品/技术',
      '指标名称\n（参数必须是核心技术指标）',
      '国际当前\n先进指标水平\n（国家+机构，产品）\n必须是企业的产品，有型号，已备案',
      '国内当前指标水平\n（机构，产品/样机）',
      '阶段性目标（2030）',
      '最终目标（2035）',
      '证明材料\n（链接，截图）',
    ]);

    expect(WHOLE_SUMMARY_COLUMNS).toHaveLength(16);
    expect(WHOLE_SUMMARY_COLUMNS.slice(0, 9)).toEqual([
      '提交编号',
      '回执号',
      '提交时间（北京时间）',
      '企业名称',
      '填报人姓名',
      '手机号',
      '产品名称',
      '产品类型',
      '所属环节',
    ]);

    expect(PART_SUMMARY_COLUMNS).toHaveLength(16);
    expect(PART_SUMMARY_COLUMNS.slice(0, 9)).toEqual([
      '提交编号',
      '回执号',
      '提交时间（北京时间）',
      '企业名称',
      '填报人姓名',
      '手机号',
      '产品名称',
      '所属环节',
      '配套整机',
    ]);

    expect(MEDICAL_ATTACHMENT_COLUMNS).toEqual([
      '提交编号',
      '回执号',
      '企业名称',
      '产品名称',
      '文件名（点击下载）',
      '文件类型',
      '文件大小（KB）',
      '下载链接',
    ]);
  });

  it('neutralizes spreadsheet formula injection and preserves leading zeros / phone numbers / 18-digit codes', () => {
    expect(sanitizeExcelText('=SUM(1,2)')).toBe("'=SUM(1,2)");
    expect(sanitizeExcelText('+1')).toBe("'+1");
    expect(sanitizeExcelText('-1')).toBe("'-1");
    expect(sanitizeExcelText('@cmd')).toBe("'@cmd");
    expect(sanitizeExcelText('\t=CMD|"/C calc"!A0')).toBe("'\t=CMD|\"/C calc\"!A0");
    expect(sanitizeExcelText('\x00=SUM(1,2)')).toBe("'=SUM(1,2)");
    expect(sanitizeExcelText('0012')).toBe('0012');
    expect(sanitizeExcelText('13800138000')).toBe('13800138000');
    expect(sanitizeExcelText('911101081234567890')).toBe('911101081234567890');
  });

  it('passes "企业甲" full acceptance round-trip on real validateSubmissionPayload normalized answers (strictly enterprise, zero enterpriseName)', async () => {
    const wholeAFileId = '11111111-2222-4333-8444-555555555555';

    // Confirm validator rejects redundant enterpriseName and accepts canonical enterprise
    const rejectedExtraKey = validateSubmissionPayload(FORM_TEMPLATE, {
      answers: {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'whole',
        enterprise: '企业甲',
        enterpriseName: '企业甲',
      },
      files: [],
    });
    expect(rejectedExtraKey.success).toBe(false);

    const wholeAAnswers = buildValidatedAnswers(
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'whole',
        enterprise: '企业甲',
        contactName: '张工',
        phone: '13800138000',
        productName: '双C形臂血管造影X射线机',
        productType: '短板产品',
        whole: {
          techItem: '0012',
          indicator: '空间分辨率\n动态范围\n图像采集速率',
          intl: '德国西门子ARTIS icono biplane：\n空间分辨率5lp/mm',
          domestic: '联影单C形臂uAngio 960：\n空间分辨率3.25lp/mm',
          goal2030: '空间分辨率≥4.0lp/mm',
          goal2035: '空间分辨率≥5.0lp/mm',
          evidence: '=SUM(1,2)',
        },
        subforms: [
          {
            category: '关键零部件',
            techItem: '平板探测器',
            indicator: '有效采集面积\n最大帧速率',
            intl: '美国Varex PaxScan 3030X',
            domestic: '奕瑞科技Pluto 0909X',
            goal2030: '帧速率≥45fps',
            goal2035: '帧速率≥60fps',
            evidence: '+1',
          },
          {
            category: '关键零部件',
            techItem: '球管',
            indicator: '阳极热容量\n焦点尺寸',
            intl: '荷兰飞利浦MRC 200',
            domestic: '国内工程样机',
            goal2030: '热容量≥3.5MHU',
            goal2035: '热容量≥5.0MHU',
            evidence: 'https://example.com/tube.png',
          },
        ],
      },
      [{ fileId: wholeAFileId, fieldId: 'evidenceZip' }],
    );

    const wholeBAnswers = buildValidatedAnswers({
      templateVersion: 'medical-equip-v1',
      enterpriseType: 'whole',
      enterprise: '企业甲',
      contactName: '张工',
      phone: '13900139000',
      productName: '光子计数CT系统',
      productType: '创新产品',
      whole: {
        techItem: '光子计数探测器CT整机',
        indicator: '空间分辨率\n能量分辨率',
        intl: '德国西门子NAEOTOM Alpha',
        domestic: '临床前样机',
        goal2030: '完成三类证注册',
        goal2035: '核心探测器100%自主',
        evidence: '-1',
      },
      subforms: [],
    });

    const partCAnswers = buildValidatedAnswers({
      templateVersion: 'medical-equip-v1',
      enterpriseType: 'part',
      enterprise: '企业甲',
      contactName: '李工',
      phone: '13800138000',
      productName: '医用高场超导磁体',
      category: '关键零部件',
      supportingMachine: '7.0T磁共振成像系统',
      part: {
        techItem: '0012',
        indicator: '磁场均匀度\n液氦挥发率',
        intl: '英国牛津仪器7T磁体',
        domestic: '3.0T量产，5.0T样机',
        goal2030: '7.0T工程样机',
        goal2035: '7.0T零挥发商业量产',
        evidence: '@cmd',
      },
    });

    const wholeA: AdminSubmissionRow = {
      seq: 1,
      receipt: 'M261217-WHOLEA0001',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1797465600, // 2026-12-17 08:00:00 UTC+8
      deletedAt: null,
      answers: wholeAAnswers,
      files: [
        {
          fileId: wholeAFileId,
          fieldId: 'evidenceZip',
          ordinal: 0,
          originalName: '证明材料.zip',
          mimeType: 'application/zip',
          sizeBytes: 1_048_576, // 1024 KB
        },
      ],
    };

    const wholeB: AdminSubmissionRow = {
      seq: 2,
      receipt: 'M261217-WHOLEB0002',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1797469200, // 2026-12-17 09:00:00 UTC+8
      deletedAt: null,
      answers: wholeBAnswers,
      files: [],
    };

    const partC: AdminSubmissionRow = {
      seq: 3,
      receipt: 'M261217-PARTC00003',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1797472800, // 2026-12-17 10:00:00 UTC+8
      deletedAt: null,
      answers: partCAnswers,
      files: [],
    };

    const legacyV21Row: AdminSubmissionRow = {
      seq: 4,
      receipt: 'F261216-LEGACY0004',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1797380000,
      deletedAt: null,
      answers: {
        companyName: '历史v2.1精密仪器演示企业',
        creditCode: '911101081234567890',
        annualRevenueWan: 5200,
      },
      files: [
        {
          fileId: 'legacy-file-004',
          fieldId: 'qualificationFiles',
          ordinal: 0,
          originalName: '旧版营业执照.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 204_800,
        },
      ],
    };

    const deletedWholeRow: AdminSubmissionRow = {
      ...wholeB,
      seq: 5,
      receipt: 'M261217-DELETED005',
      status: 'deleted',
      deletedAt: 1797476000,
    };

    const mixedInput: AdminSubmissionRow[] = [
      partC,
      wholeB,
      deletedWholeRow,
      legacyV21Row,
      wholeA,
    ];
    const origin = 'https://form.sensor-cloud.org/';

    const wholeModel = buildWholeWorkbookModel(mixedInput, origin);
    expect(wholeModel.summarySheet.rows).toHaveLength(4);
    expect(wholeModel.summarySheet.rows.map((r) => r.enterpriseName)).toEqual([
      '企业甲',
      '企业甲',
      '企业甲',
      '企业甲',
    ]);
    expect(wholeModel.attachmentSheet.rows).toHaveLength(1);
    expect(wholeModel.attachmentSheet.rows[0]!.enterpriseName).toBe('企业甲');
    expect(buildMedicalWorkbookModel('whole', mixedInput, origin).summarySheet.rows).toHaveLength(4);

    const partModel = buildPartWorkbookModel(mixedInput, origin);
    expect(partModel.summarySheet.rows).toHaveLength(1);
    expect(partModel.summarySheet.rows[0]!.enterpriseName).toBe('企业甲');
    expect(partModel.attachmentSheet.rows).toHaveLength(0);
    expect(buildMedicalWorkbookModel('part', mixedInput, origin).summarySheet.rows).toHaveLength(1);

    // 1) Generate & reload real binary 高端医疗装备产品征集表-整机侧.xlsx
    const wholeBytes = await generateMedicalSideXlsxBytes('whole', mixedInput, origin);
    expect([wholeBytes[0], wholeBytes[1], wholeBytes[2], wholeBytes[3]]).toEqual([
      0x50, 0x4b, 0x03, 0x04,
    ]);

    const wholeWb = new ExcelJS.Workbook();
    await wholeWb.xlsx.load(
      wholeBytes.buffer.slice(
        wholeBytes.byteOffset,
        wholeBytes.byteOffset + wholeBytes.byteLength,
      ) as ArrayBuffer,
    );

    expect(wholeWb.worksheets.map((ws) => ws.name)).toEqual(['数据汇总', '附件索引']);
    const wholeSummaryWs = wholeWb.getWorksheet('数据汇总')!;
    const wholeAttWs = wholeWb.getWorksheet('附件索引')!;

    expect(wholeSummaryWs.model.merges ?? []).toEqual([]);
    expect(wholeAttWs.model.merges ?? []).toEqual([]);

    expect(readRowHeaders(wholeSummaryWs)).toEqual([...WHOLE_SUMMARY_COLUMNS]);
    expect(wholeSummaryWs.getRow(1).getCell(11).alignment?.wrapText).toBe(true);
    expect(getDataRowCount(wholeSummaryWs)).toBe(4);

    for (const excelRowNum of [2, 3, 4]) {
      const r = wholeSummaryWs.getRow(excelRowNum);
      expect(r.getCell(1).value).toBe(1);
      expect(typeof r.getCell(1).value).toBe('number');
      expect(r.getCell(2).value).toBe('M261217-WHOLEA0001');
      expect(r.getCell(2).numFmt).toBe('@');
      expect(r.getCell(3).value).toBe('2026-12-17 08:00:00');
      expect(r.getCell(4).value).toBe('企业甲');
      expect(r.getCell(5).value).toBe('张工');
      expect(r.getCell(6).value).toBe('13800138000');
      expect(typeof r.getCell(6).value).toBe('string');
      expect(r.getCell(6).numFmt).toBe('@');
      expect(r.getCell(7).value).toBe('双C形臂血管造影X射线机');
      expect(r.getCell(8).value).toBe('短板产品');
    }

    expect(wholeSummaryWs.getRow(2).getCell(9).value).toBe('整机');
    expect(wholeSummaryWs.getRow(2).getCell(10).value).toBe('0012');
    expect(typeof wholeSummaryWs.getRow(2).getCell(10).value).toBe('string');
    expect(wholeSummaryWs.getRow(2).getCell(10).numFmt).toBe('@');
    expect(wholeSummaryWs.getRow(2).getCell(11).alignment?.wrapText).toBe(true);
    expect(wholeSummaryWs.getRow(2).getCell(16).formula).toBeUndefined();
    expect(wholeSummaryWs.getRow(2).getCell(16).value).toBe("'=SUM(1,2)");
    expect(wholeSummaryWs.getRow(2).getCell(16).numFmt).toBe('@');

    expect(wholeSummaryWs.getRow(3).getCell(9).value).toBe('关键零部件');
    expect(wholeSummaryWs.getRow(3).getCell(10).value).toBe('平板探测器');
    expect(wholeSummaryWs.getRow(3).getCell(16).formula).toBeUndefined();
    expect(wholeSummaryWs.getRow(3).getCell(16).value).toBe("'+1");

    expect(wholeSummaryWs.getRow(4).getCell(9).value).toBe('关键零部件');
    expect(wholeSummaryWs.getRow(4).getCell(10).value).toBe('球管');
    expect(wholeSummaryWs.getRow(4).getCell(16).value).toBe('https://example.com/tube.png');

    const row5 = wholeSummaryWs.getRow(5);
    expect(row5.getCell(1).value).toBe(2);
    expect(row5.getCell(4).value).toBe('企业甲');
    expect(row5.getCell(6).value).toBe('13900139000');
    expect(row5.getCell(6).numFmt).toBe('@');
    expect(row5.getCell(7).value).toBe('光子计数CT系统');
    expect(row5.getCell(8).value).toBe('创新产品');
    expect(row5.getCell(9).value).toBe('整机');
    expect(row5.getCell(16).formula).toBeUndefined();
    expect(row5.getCell(16).value).toBe("'-1");

    expect(readRowHeaders(wholeAttWs)).toEqual([...MEDICAL_ATTACHMENT_COLUMNS]);
    expect(getDataRowCount(wholeAttWs)).toBe(1);
    const wholeAttRow2 = wholeAttWs.getRow(2);
    expect(wholeAttRow2.getCell(1).value).toBe(1);
    expect(wholeAttRow2.getCell(2).value).toBe('M261217-WHOLEA0001');
    expect(wholeAttRow2.getCell(3).value).toBe('企业甲');
    expect(wholeAttRow2.getCell(4).value).toBe('双C形臂血管造影X射线机');
    expect(wholeAttRow2.getCell(5).value).toEqual({
      text: '证明材料.zip',
      hyperlink: `https://form.sensor-cloud.org/admin/api/v1/files/${wholeAFileId}?download=1`,
    });
    expect(wholeAttRow2.getCell(6).value).toBe('application/zip');
    expect(wholeAttRow2.getCell(7).value).toBe(1024);
    expect(wholeAttRow2.getCell(8).value).toBe(
      `https://form.sensor-cloud.org/admin/api/v1/files/${wholeAFileId}?download=1`,
    );

    // 2) Generate & reload real binary 高端医疗装备产品征集表-部件侧.xlsx
    const partBytes = await generateMedicalSideXlsxBytes('part', mixedInput, origin);
    const partWb = new ExcelJS.Workbook();
    await partWb.xlsx.load(
      partBytes.buffer.slice(
        partBytes.byteOffset,
        partBytes.byteOffset + partBytes.byteLength,
      ) as ArrayBuffer,
    );

    expect(partWb.worksheets.map((ws) => ws.name)).toEqual(['数据汇总', '附件索引']);
    const partSummaryWs = partWb.getWorksheet('数据汇总')!;
    const partAttWs = partWb.getWorksheet('附件索引')!;

    expect(partSummaryWs.model.merges ?? []).toEqual([]);
    expect(partAttWs.model.merges ?? []).toEqual([]);
    expect(readRowHeaders(partSummaryWs)).toEqual([...PART_SUMMARY_COLUMNS]);

    expect(getDataRowCount(partSummaryWs)).toBe(1);
    const partRow2 = partSummaryWs.getRow(2);
    expect(partRow2.getCell(1).value).toBe(3);
    expect(partRow2.getCell(2).value).toBe('M261217-PARTC00003');
    expect(partRow2.getCell(4).value).toBe('企业甲');
    expect(partRow2.getCell(5).value).toBe('李工');
    expect(partRow2.getCell(6).value).toBe('13800138000');
    expect(partRow2.getCell(6).numFmt).toBe('@');
    expect(partRow2.getCell(7).value).toBe('医用高场超导磁体');
    expect(partRow2.getCell(8).value).toBe('关键零部件');
    expect(partRow2.getCell(9).value).toBe('7.0T磁共振成像系统');
    expect(partRow2.getCell(10).value).toBe('0012');
    expect(typeof partRow2.getCell(10).value).toBe('string');
    expect(partRow2.getCell(10).numFmt).toBe('@');
    expect(partRow2.getCell(16).formula).toBeUndefined();
    expect(partRow2.getCell(16).value).toBe("'@cmd");
    expect(partRow2.getCell(16).numFmt).toBe('@');

    expect(readRowHeaders(partAttWs)).toEqual([...MEDICAL_ATTACHMENT_COLUMNS]);
    expect(getDataRowCount(partAttWs)).toBe(0);
    expect(partAttWs.rowCount).toBe(1);
  });

  it('preserves raw uploaded .zip files intact without unpacking, names entries from canonical enterprise key (001_企业甲_...zip), and splits <= 250 MB volumes via ZipPassThrough (method 0)', async () => {
    expect(sanitizeArchiveSegment('../../企业甲:医疗*装备?"<>|. ')).toBe('企业甲_医疗_装备');

    const innerZip1 = zipSync({
      '检测报告.pdf': new TextEncoder().encode('%PDF-1.7 enterprise-1 report'),
    });
    const innerZip2 = zipSync({
      '备案凭证.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });

    const fileUuid1 = 'aaaaaaaa-1111-4111-8111-111111111111';
    const fileUuid2 = 'bbbbbbbb-2222-4222-8222-222222222222';

    const validatedEnt1Answers = buildValidatedAnswers(
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'whole',
        enterprise: '企业甲',
        contactName: '张工',
        phone: '13800138000',
        productName: '血管造影机',
        productType: '短板产品',
        whole: {
          techItem: '血管造影机',
          indicator: '分辨率',
          intl: '西门子',
          domestic: '联影',
          goal2030: '达标',
          goal2035: '领先',
          evidence: '',
        },
        subforms: [],
      },
      [{ fileId: fileUuid1, fieldId: 'evidenceZip' }],
    );

    const validatedEnt2Answers = buildValidatedAnswers(
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'part',
        enterprise: '企业乙/医疗:部件厂',
        contactName: '赵工',
        phone: '13700137000',
        productName: '高频高压发生器',
        category: '关键零部件',
        supportingMachine: 'DSA整机',
        part: {
          techItem: '高压发生器',
          indicator: '功率',
          intl: 'Spellman',
          domestic: '样机',
          goal2030: '80kW',
          goal2035: '100kW',
          evidence: '',
        },
      },
      [{ fileId: fileUuid2, fieldId: 'evidenceZip' }],
    );

    const rows: AdminSubmissionRow[] = [
      {
        seq: 1,
        receipt: 'M261217-0001',
        previousReceipt: null,
        status: 'active',
        submittedAt: 1797465600,
        deletedAt: null,
        answers: validatedEnt1Answers,
        files: [
          {
            fileId: fileUuid1,
            fieldId: 'evidenceZip',
            ordinal: 0,
            originalName: '证明材料.zip',
            mimeType: 'application/zip',
            sizeBytes: innerZip1.byteLength,
          },
        ],
      },
      {
        seq: 2,
        receipt: 'M261217-0002',
        previousReceipt: null,
        status: 'active',
        submittedAt: 1797465700,
        deletedAt: null,
        answers: validatedEnt2Answers,
        files: [
          {
            fileId: fileUuid2,
            fieldId: 'evidenceZip',
            ordinal: 0,
            originalName: '..\\证明材料.zip',
            mimeType: 'application/zip',
            sizeBytes: innerZip2.byteLength,
          },
        ],
      },
      {
        seq: 12,
        receipt: 'M261217-0012',
        previousReceipt: null,
        status: 'active',
        submittedAt: 1797465800,
        deletedAt: null,
        answers: {
          templateVersion: 'medical-equip-v1',
          enterpriseType: 'whole',
          enterprise: '企业甲',
          productName: '第二款产品',
        },
        files: [
          {
            fileId: 'fid-zip-12a',
            fieldId: 'evidenceZip',
            ordinal: 0,
            originalName: '证明材料.zip',
            mimeType: 'application/zip',
            sizeBytes: innerZip1.byteLength,
          },
          {
            fileId: 'fid-zip-12b',
            fieldId: 'evidenceZip',
            ordinal: 1,
            originalName: '证明材料.zip',
            mimeType: 'application/zip',
            sizeBytes: innerZip2.byteLength,
          },
        ],
      },
    ];

    const entries = buildMedicalZipArchiveEntries(rows);
    expect(entries.map((e) => e.archiveName)).toEqual([
      '001_企业甲_证明材料.zip',
      '002_企业乙_医疗_部件厂_证明材料.zip',
      '012_1_企业甲_证明材料.zip',
      '012_2_企业甲_证明材料.zip',
    ]);

    const heavyEntries = Array.from({ length: 15 }, (_, idx) => ({
      archiveName: `${String(idx + 1).padStart(3, '0')}_企业_证明材料.zip`,
      sizeBytes: 19_000_000,
    }));
    const volumes = planZipVolumes(heavyEntries, ZIP_MAX_VOLUME_BYTES, {
      slug: '高端医疗装备产品征集',
      date: '20261217',
    });
    expect(volumes).toHaveLength(2);
    expect(volumes[0]!.estimatedBytes).toBeLessThanOrEqual(250_000_000);
    expect(volumes[1]!.estimatedBytes).toBeLessThanOrEqual(250_000_000);
    expect(volumes[0]!.fileName).toBe('高端医疗装备产品征集_附件汇总_20261217_第1卷共2卷.zip');
    expect(volumes[1]!.fileName).toBe('高端医疗装备产品征集_附件汇总_20261217_第2卷共2卷.zip');

    const twoRows = rows.slice(0, 2);
    const downloadedVolumes: { fileName: string; bytes: Uint8Array; mimeType: string }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/admin/api/v1/submissions')) {
        const listResp: AdminSubmissionsListResponse = {
          items: twoRows,
          nextCursor: null,
          maxSeq: 2,
        };
        return new Response(JSON.stringify(listResp), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(fileUuid1)) {
        return new Response(innerZip1, { status: 200 });
      }
      if (url.includes(fileUuid2)) {
        return new Response(innerZip2, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as unknown as typeof fetch;

    const zipResult = await exportAttachmentsZipVolumes({
      slug: '高端医疗装备产品征集',
      date: '20261217',
      fetchImpl: fetchMock,
      downloadImpl: (bytes, fileName, mimeType) => {
        downloadedVolumes.push({ bytes, fileName, mimeType });
      },
    });

    expect(zipResult).toEqual({ volumeCount: 1, fileCount: 2 });
    expect(downloadedVolumes).toHaveLength(1);
    expect(downloadedVolumes[0]!.fileName).toBe('高端医疗装备产品征集_附件汇总_20261217.zip');

    const outerZip = downloadedVolumes[0]!.bytes;
    const method = outerZip[8]! | (outerZip[9]! << 8);
    expect(method).toBe(0);

    const unpackedOuter = unzipSync(outerZip);
    expect(Object.keys(unpackedOuter)).toEqual([
      '001_企业甲_证明材料.zip',
      '002_企业乙_医疗_部件厂_证明材料.zip',
    ]);
    expect(unpackedOuter['001_企业甲_证明材料.zip']).toEqual(innerZip1);
    expect(unpackedOuter['002_企业乙_医疗_部件厂_证明材料.zip']).toEqual(innerZip2);

    const directOuter = await createPassThroughZipBytes([
      { archiveName: '001_企业甲_证明材料.zip', data: innerZip1 },
    ]);
    expect(directOuter[8]! | (directOuter[9]! << 8)).toBe(0);
  });

  it('paginates fetchAllMatchingSubmissions with enterpriseType + maxSeq snapshot pinning and triggers exact whole/part Excel downloads', async () => {
    const requestedUrls: string[] = [];
    const validatedWholeAnswers = buildValidatedAnswers({
      templateVersion: 'medical-equip-v1',
      enterpriseType: 'whole',
      enterprise: '联影医疗',
      contactName: '王工',
      phone: '13900139000',
      productName: '5.0T磁共振',
      productType: '创新产品',
      whole: {
        techItem: '全身5.0T磁共振整机',
        indicator: '场强',
        intl: '西门子',
        domestic: '联影uMR Jupiter 5T',
        goal2030: '普及推广',
        goal2035: '下一代超高场',
        evidence: '已获NMPA三类证',
      },
      subforms: [],
    });

    const wholeRow1: AdminSubmissionRow = {
      seq: 10,
      receipt: 'M261217-0010',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1797465600,
      deletedAt: null,
      answers: validatedWholeAnswers,
      files: [],
    };
    const wholeRow2: AdminSubmissionRow = {
      ...wholeRow1,
      seq: 5,
      receipt: 'M261217-0005',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      const parsed = new URL(url, 'https://form.sensor-cloud.org');
      const cursor = parsed.searchParams.get('cursor');
      const et = parsed.searchParams.get('enterpriseType');

      if (et === 'part') {
        return new Response(
          JSON.stringify({
            items: [],
            nextCursor: null,
            maxSeq: 10,
          } satisfies AdminSubmissionsListResponse),
          { status: 200 },
        );
      }

      if (!cursor) {
        return new Response(
          JSON.stringify({
            items: [wholeRow1],
            nextCursor: 5,
            maxSeq: 10,
          } satisfies AdminSubmissionsListResponse),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          items: [wholeRow2],
          nextCursor: null,
          maxSeq: 12,
        } satisfies AdminSubmissionsListResponse),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const fetched = await fetchAllMatchingSubmissions({
      status: 'active',
      q: '磁共振',
      enterpriseType: 'whole',
      fetchImpl: fetchMock,
    });
    expect(fetched.map((r) => r.seq)).toEqual([5, 10]);
    expect(requestedUrls[0]).toContain('enterpriseType=whole');
    expect(requestedUrls[0]).toContain('status=active');
    expect(requestedUrls[1]).toContain('cursor=5');
    expect(requestedUrls[1]).toContain('maxSeq=10');

    const downloads: { fileName: string; bytes: Uint8Array }[] = [];
    const wholeRes = await exportWholeSideExcel({
      fetchImpl: fetchMock,
      originUrl: 'https://form.sensor-cloud.org',
      downloadImpl: (bytes, fileName) => downloads.push({ bytes, fileName }),
    });
    expect(wholeRes.fileName).toBe(WHOLE_EXCEL_FILENAME);
    expect(wholeRes.rowCount).toBe(2);

    const partRes = await exportPartSideExcel({
      fetchImpl: fetchMock,
      originUrl: 'https://form.sensor-cloud.org',
      downloadImpl: (bytes, fileName) => downloads.push({ bytes, fileName }),
    });
    expect(partRes.fileName).toBe(PART_EXCEL_FILENAME);
    expect(partRes.rowCount).toBe(0);
    expect(downloads.map((d) => d.fileName)).toEqual([
      '高端医疗装备产品征集表-整机侧.xlsx',
      '高端医疗装备产品征集表-部件侧.xlsx',
    ]);
  });
});
