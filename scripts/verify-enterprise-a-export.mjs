#!/usr/bin/env node
/**
 * “企业甲”双独立工作簿真实生成与磁盘读回自动核验脚本
 *
 * 运行方式（跨 Windows / Linux 免安装额外全局工具）：
 *   node scripts/verify-enterprise-a-export.mjs [输出目录]
 *   SAMPLE_OUT_DIR=/tmp/itei-sample-verify node scripts/verify-enterprise-a-export.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJSImport from 'exceljs';
import { zipSync } from 'fflate';
import { createServer } from 'vite';

const ExcelJS = ExcelJSImport?.Workbook ? ExcelJSImport : ExcelJSImport.default;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

function resolveOutputDirectory(argv) {
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' || arg === '--outDir' || arg === '-o') {
      if (argv[i + 1]) {
        return path.resolve(process.cwd(), argv[i + 1]);
      }
    } else if (arg.startsWith('--out-dir=')) {
      return path.resolve(process.cwd(), arg.slice('--out-dir='.length));
    } else if (arg.startsWith('--outDir=')) {
      return path.resolve(process.cwd(), arg.slice('--outDir='.length));
    } else if (!arg.startsWith('-')) {
      return path.resolve(process.cwd(), arg);
    }
  }

  if (process.env.SAMPLE_OUT_DIR && process.env.SAMPLE_OUT_DIR.trim().length > 0) {
    return path.resolve(process.cwd(), process.env.SAMPLE_OUT_DIR.trim());
  }

  return path.resolve(repoRoot, 'artifacts', 'enterprise-a-samples');
}

function readRowHeaders(worksheet) {
  const headerRow = worksheet.getRow(1);
  const headers = [];
  for (let col = 1; col <= headerRow.cellCount; col += 1) {
    const val = headerRow.getCell(col).value;
    headers.push(val === null || val === undefined ? '' : String(val));
  }
  return headers;
}

function countMergedCells(worksheet) {
  const modelMerges = Array.isArray(worksheet.model?.merges) ? worksheet.model.merges.length : 0;
  let mergedFlagCount = 0;
  for (let r = 1; r <= worksheet.rowCount; r += 1) {
    const row = worksheet.getRow(r);
    for (let c = 1; c <= worksheet.columnCount; c += 1) {
      if (row.getCell(c).isMerged) {
        mergedFlagCount += 1;
      }
    }
  }
  return Math.max(modelMerges, mergedFlagCount);
}

function normalizeViaValidator(validateSubmissionPayload, template, rawAnswers, filesMeta) {
  const validation = validateSubmissionPayload(template, {
    answers: rawAnswers,
    files: filesMeta.map((f) => ({ fileId: f.fileId, fieldId: f.fieldId })),
  });
  assert.equal(
    validation.success,
    true,
    `企业甲样例载荷未通过 validateSubmissionPayload 校验：${JSON.stringify(validation.fieldErrors ?? validation)}`,
  );
  const normalizedAnswers = validation.data.answers;
  assert.equal(
    'enterpriseName' in normalizedAnswers,
    false,
    '归一化入库 answers 中严禁存在冗余字段 enterpriseName',
  );
  assert.equal(normalizedAnswers.enterprise, '企业甲', '归一化入库 answers.enterprise 必须为 企业甲');
  return normalizedAnswers;
}

function buildEnterpriseASampleRows(
  validateSubmissionPayload,
  template,
  sampleZipSizeBytes,
  fileId,
) {
  const wholeAFiles = [
    {
      fileId,
      fieldId: 'evidenceZip',
      ordinal: 0,
      originalName: '企业甲-DSA整机证明材料.zip',
      mimeType: 'application/zip',
      sizeBytes: sampleZipSizeBytes,
    },
  ];

  // 1. 整机 A（seq: 1，企业甲，血管造影X射线机，短板产品，带“DSA数字平板探测器”与“医用X射线球管”两项关键零部件配套子表单，关联 1 个 ZIP 附件）
  const wholeA = {
    seq: 1,
    receipt: 'M261217-ENT-A-0001',
    previousReceipt: null,
    status: 'active',
    submittedAt: 1797465600, // 2026-12-17 08:00:00（北京时间）
    deletedAt: null,
    answers: normalizeViaValidator(
      validateSubmissionPayload,
      template,
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'whole',
        enterprise: '企业甲',
        contactName: '张工',
        phone: '13800138000',
        productName: '血管造影X射线机',
        productType: '短板产品',
        whole: {
          techItem: '0012',
          indicator: '空间分辨率\n动态范围\n图像采集速率',
          intl: '德国西门子医疗ARTIS icono biplane：\n空间分辨率5.0lp/mm\n动态范围16bit\n图像采集速率30fps',
          domestic: '上海联影医疗uAngio 960：\n空间分辨率3.25lp/mm\n动态范围16bit\n图像采集速率30fps',
          goal2030: '空间分辨率≥4.5lp/mm\n动态范围≥16bit\n图像采集速率≥30fps',
          goal2035: '空间分辨率≥5.2lp/mm\n动态范围≥16bit\n图像采集速率≥60fps',
          evidence: '=SUM(1,2)',
        },
        subforms: [
          {
            category: '关键零部件',
            techItem: 'DSA数字平板探测器',
            indicator: '有效采集面积\n最大帧速率\n像素尺寸',
            intl: '美国Varex公司PaxScan 3030X：\n有效采集面积≥298mm×298mm\n最大帧速率≥30fps\n像素尺寸≤154μm',
            domestic: '上海奕瑞科技Pluto 0909X：\n有效采集面积300mm×300mm\n最大帧速率30fps\n像素尺寸150μm',
            goal2030: '有效采集面积≥300mm×400mm\n最大帧速率≥45fps\n像素尺寸≤120μm',
            goal2035: '有效采集面积≥400mm×400mm\n最大帧速率≥60fps\n像素尺寸≤100μm',
            evidence: '已随整机证明材料压缩包附型式检验报告截图',
          },
          {
            category: '关键零部件',
            techItem: '医用X射线球管',
            indicator: '阳极热容量\n微焦点尺寸\n连续透视功率',
            intl: '荷兰飞利浦MRC 200 GS 0407：\n阳极热容量≥3.7MHU\n微焦点尺寸0.4mm/0.7mm\n液态金属轴承长寿命',
            domestic: '国内液态金属轴承球管工程样机：\n阳极热容量2.4MHU\n微焦点尺寸0.5mm/0.8mm',
            goal2030: '阳极热容量≥3.5MHU\n微焦点尺寸≤0.4mm\n平均寿命≥10万次曝光',
            goal2035: '阳极热容量≥5.0MHU\n微焦点尺寸≤0.3mm\n核心轴承材料100%自主可控',
            evidence: 'https://example.sensor-cloud.org/evidence/xray-tube-0012',
          },
        ],
      },
      wholeAFiles,
    ),
    files: wholeAFiles,
  };

  // 2. 整机 B（seq: 2，企业甲，超高场磁共振成像系统，创新产品，0 项配套子表单，无附件）
  const wholeB = {
    seq: 2,
    receipt: 'M261217-ENT-A-0002',
    previousReceipt: null,
    status: 'active',
    submittedAt: 1797469200, // 2026-12-17 09:00:00（北京时间）
    deletedAt: null,
    answers: normalizeViaValidator(
      validateSubmissionPayload,
      template,
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'whole',
        enterprise: '企业甲',
        contactName: '张工',
        phone: '13800138000',
        productName: '超高场磁共振成像系统',
        productType: '创新产品',
        whole: {
          techItem: '7.0T超高场全身磁共振成像系统',
          indicator: '主磁场强度\n磁场均匀度（40cm DSV）\n最大梯度场强',
          intl: '德国西门子医疗MAGNETOM Terra.X（7.0T）：\n磁场均匀度≤0.5ppm\n最大梯度场强135mT/m',
          domestic: '联影医疗uMR Jupiter 5.0T已获批上市；7.0T全身系统处于科研样机攻关阶段',
          goal2030: '完成7.0T全身磁共振NMPA创新医疗器械注册取证\n最大梯度场强≥130mT/m',
          goal2035: '实现无液氦高温超导7.0T临床推广\n最大梯度场强≥160mT/m',
          evidence: '国家创新医疗器械特别审查公示链接',
        },
        subforms: [],
      },
      [],
    ),
    files: [],
  };

  // 3. 独立部件 C（seq: 3，企业甲，光子计数探测器模块，关键零部件，配套整机“光子计数螺旋CT整机”，无附件）
  const partC = {
    seq: 3,
    receipt: 'M261217-ENT-A-0003',
    previousReceipt: null,
    status: 'active',
    submittedAt: 1797472800, // 2026-12-17 10:00:00（北京时间）
    deletedAt: null,
    answers: normalizeViaValidator(
      validateSubmissionPayload,
      template,
      {
        templateVersion: 'medical-equip-v1',
        enterpriseType: 'part',
        enterprise: '企业甲',
        contactName: '李工',
        phone: '13800138000',
        productName: '光子计数探测器模块',
        category: '关键零部件',
        supportingMachine: '光子计数螺旋CT整机',
        part: {
          techItem: '0012',
          indicator: '探测器像素尺寸\n最高计数率\n能量分辨率（FWHM）',
          intl: '德国西门子医疗NAEOTOM Alpha配套碲化镉（CdTe）探测器模块：\n像素尺寸0.151mm×0.176mm\n计数率≥10^8 cps/mm²',
          domestic: '国内碲锌镉（CZT）光子计数探测器工程样机：\n像素尺寸0.25mm×0.25mm\n计数率5×10^7 cps/mm²',
          goal2030: '像素尺寸≤0.18mm×0.18mm\n计数率≥1×10^8 cps/mm²\n能量分辨率≤6%',
          goal2035: '像素尺寸≤0.12mm×0.12mm\n计数率≥2×10^8 cps/mm²\n晶体生长良率≥85%',
          evidence: '=SUM(1,2)',
        },
      },
      [],
    ),
    files: [],
  };

  return [wholeA, wholeB, partC];
}

function verifySummaryTextColumnsFormatting(worksheet, expectedDataRowCount) {
  for (let rowIdx = 2; rowIdx <= expectedDataRowCount + 1; rowIdx += 1) {
    const row = worksheet.getRow(rowIdx);
    // Col 1 is integer seq (`提交编号`)
    const seqCell = row.getCell(1);
    assert.equal(typeof seqCell.value, 'number', `第 ${rowIdx} 行第 1 列（提交编号）应为整数类型`);
    assert.equal(Number.isInteger(seqCell.value), true, `第 ${rowIdx} 行第 1 列（提交编号）必须为整数`);

    // Cols 2..16 must all have numFmt === '@' and string values
    for (let colIdx = 2; colIdx <= 16; colIdx += 1) {
      const cell = row.getCell(colIdx);
      assert.equal(
        cell.numFmt,
        '@',
        `工作表「${worksheet.name}」第 ${rowIdx} 行第 ${colIdx} 列 numFmt 必须为 '@'，实际为 ${cell.numFmt}`,
      );
      assert.equal(
        typeof cell.value,
        'string',
        `工作表「${worksheet.name}」第 ${rowIdx} 行第 ${colIdx} 列单元格值必须为 string，实际为 ${typeof cell.value}`,
      );
      assert.equal(
        cell.formula,
        undefined,
        `工作表「${worksheet.name}」第 ${rowIdx} 行第 ${colIdx} 列严禁生成可执行 Excel 公式`,
      );
    }
  }
}

async function main() {
  const outDir = resolveOutputDirectory(process.argv);
  fs.mkdirSync(outDir, { recursive: true });

  const vite = await createServer({
    root: repoRoot,
    logLevel: 'error',
    appType: 'custom',
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
    },
    optimizeDeps: {
      noDiscovery: true,
      entries: [],
    },
  });

  try {
    const templateMod = await vite.ssrLoadModule('/shared/template.ts');
    const validatorMod = await vite.ssrLoadModule('/shared/validator.ts');
    const exportersMod = await vite.ssrLoadModule('/src/admin/exporters.ts');
    const exportCoreMod = await vite.ssrLoadModule('/src/admin/utils/export-core.ts');

    const { FORM_TEMPLATE } = templateMod;
    const { validateSubmissionPayload } = validatorMod;
    const { generateMedicalSideXlsxBytes } = exportersMod;
    const {
      WHOLE_EXCEL_FILENAME,
      PART_EXCEL_FILENAME,
      WHOLE_SUMMARY_COLUMNS,
      PART_SUMMARY_COLUMNS,
      MEDICAL_ATTACHMENT_COLUMNS,
      SUMMARY_SHEET_NAME,
      ATTACHMENT_SHEET_NAME,
      buildMedicalZipArchiveEntries,
    } = exportCoreMod;

    const originUrl = 'https://form.sensor-cloud.org';
    const sampleFileId = '11111111-2222-4333-8444-555555555555';
    const sampleZipBytes = zipSync({
      '企业甲-DSA检测报告摘要.txt': new TextEncoder().encode(
        '企业甲 血管造影X射线机（型号 0012）型式检验与备案证明材料',
      ),
    });
    const sampleRows = buildEnterpriseASampleRows(
      validateSubmissionPayload,
      FORM_TEMPLATE,
      sampleZipBytes.byteLength,
      sampleFileId,
    );

    // 校验 ZIP 归档文件名基于标准 enterprise 键正确生成
    const zipEntries = buildMedicalZipArchiveEntries(sampleRows);
    assert.equal(zipEntries.length, 1);
    assert.equal(zipEntries[0].archiveName, '001_企业甲_企业甲-DSA整机证明材料.zip');

    // 调用真实导出函数生成双独立工作簿字节流并落盘
    const [wholeXlsxBytes, partXlsxBytes] = await Promise.all([
      generateMedicalSideXlsxBytes('whole', sampleRows, originUrl),
      generateMedicalSideXlsxBytes('part', sampleRows, originUrl),
    ]);

    const wholeFilePath = path.join(outDir, WHOLE_EXCEL_FILENAME);
    const partFilePath = path.join(outDir, PART_EXCEL_FILENAME);

    fs.writeFileSync(wholeFilePath, wholeXlsxBytes);
    fs.writeFileSync(partFilePath, partXlsxBytes);

    assert.equal(fs.existsSync(wholeFilePath), true, '整机侧 .xlsx 未成功写入磁盘');
    assert.equal(fs.existsSync(partFilePath), true, '部件侧 .xlsx 未成功写入磁盘');

    // ========================================================================
    // 从磁盘读回《高端医疗装备产品征集表-整机侧.xlsx》并逐项断言
    // ========================================================================
    const wholeWb = new ExcelJS.Workbook();
    await wholeWb.xlsx.readFile(wholeFilePath);

    const wholeSheetNames = wholeWb.worksheets.map((ws) => ws.name);
    assert.deepEqual(
      wholeSheetNames,
      [SUMMARY_SHEET_NAME, ATTACHMENT_SHEET_NAME],
      '整机侧工作簿工作表名称顺序不符',
    );

    const wholeSummaryWs = wholeWb.getWorksheet(SUMMARY_SHEET_NAME);
    const wholeAttWs = wholeWb.getWorksheet(ATTACHMENT_SHEET_NAME);

    const wholeSummaryMerged = countMergedCells(wholeSummaryWs);
    const wholeAttMerged = countMergedCells(wholeAttWs);
    assert.equal(wholeSummaryMerged, 0, '整机侧「数据汇总」必须零合并单元格');
    assert.equal(wholeAttMerged, 0, '整机侧「附件索引」必须零合并单元格');

    const wholeHeaders = readRowHeaders(wholeSummaryWs);
    assert.equal(wholeHeaders.length, 16, '整机侧「数据汇总」表头必须严格为 16 列');
    assert.deepEqual(
      wholeHeaders,
      [...WHOLE_SUMMARY_COLUMNS],
      '整机侧「数据汇总」16 列表头必须与原表第 2 行规范逐字完全一致',
    );

    const wholeDataRowCount = wholeSummaryWs.rowCount - 1;
    assert.equal(
      wholeDataRowCount,
      4,
      `整机侧「数据汇总」明细行（不含表头）必须严格为 4 行，实际为 ${wholeDataRowCount} 行`,
    );

    verifySummaryTextColumnsFormatting(wholeSummaryWs, 4);

    const wholeRowsSnapshot = [2, 3, 4, 5].map((rIdx) => {
      const r = wholeSummaryWs.getRow(rIdx);
      return {
        seq: r.getCell(1).value,
        receipt: r.getCell(2).value,
        enterprise: r.getCell(4).value,
        contactName: r.getCell(5).value,
        phone: r.getCell(6).value,
        phoneNumFmt: r.getCell(6).numFmt,
        productName: r.getCell(7).value,
        productType: r.getCell(8).value,
        category: r.getCell(9).value,
        techItem: r.getCell(10).value,
        indicator: r.getCell(11).value,
        indicatorWrapText: Boolean(r.getCell(11).alignment?.wrapText),
        evidence: r.getCell(16).value,
      };
    });

    // 整机 A 占前 3 行，提交编号同为 1，企业名称列全部为 企业甲，所属环节依次为 整机、关键零部件、关键零部件
    assert.deepEqual(
      wholeRowsSnapshot.map((r) => r.seq),
      [1, 1, 1, 2],
      '整机侧 4 行明细的提交编号必须依次为 [1, 1, 1, 2]',
    );
    assert.deepEqual(
      wholeRowsSnapshot.map((r) => r.enterprise),
      ['企业甲', '企业甲', '企业甲', '企业甲'],
      '整机侧 4 行明细的企业名称列必须全部为 企业甲',
    );
    assert.deepEqual(
      wholeRowsSnapshot.map((r) => r.category),
      ['整机', '关键零部件', '关键零部件', '整机'],
      '整机侧 4 行明细的所属环节必须依次为 [整机, 关键零部件, 关键零部件, 整机]',
    );
    assert.deepEqual(
      wholeRowsSnapshot.map((r) => r.techItem),
      ['0012', 'DSA数字平板探测器', '医用X射线球管', '7.0T超高场全身磁共振成像系统'],
      '整机侧主要产品/技术展开顺序或前导零 0012 保留异常',
    );
    assert.equal(wholeRowsSnapshot[0].phone, '13800138000', '手机号必须保持字符串 13800138000');
    assert.equal(wholeRowsSnapshot[0].phoneNumFmt, '@', '手机号单元格 numFmt 必须为 @');
    assert.equal(
      wholeRowsSnapshot[0].indicator.includes('\n'),
      true,
      '多行核心技术指标必须完整保留换行符',
    );
    assert.equal(wholeRowsSnapshot[0].indicatorWrapText, true, '多行指标单元格必须开启 wrapText');
    assert.equal(
      wholeRowsSnapshot[0].evidence,
      "'=SUM(1,2)",
      '公式注入测试值 =SUM(1,2) 必须被转义为单引号前缀纯文本',
    );
    assert.equal(wholeRowsSnapshot[3].productName, '超高场磁共振成像系统');
    assert.equal(wholeRowsSnapshot[3].productType, '创新产品');

    // 整机侧「附件索引」严格 1 行明细，且超链接指向 /admin/api/v1/files/<fileId>?download=1
    const wholeAttHeaders = readRowHeaders(wholeAttWs);
    assert.deepEqual(wholeAttHeaders, [...MEDICAL_ATTACHMENT_COLUMNS]);
    const wholeAttDataRows = wholeAttWs.rowCount - 1;
    assert.equal(wholeAttDataRows, 1, '整机侧「附件索引」明细行必须严格为 1 行');

    const attRow2 = wholeAttWs.getRow(2);
    assert.equal(attRow2.getCell(1).value, 1);
    assert.equal(attRow2.getCell(3).value, '企业甲');
    assert.equal(attRow2.getCell(4).value, '血管造影X射线机');

    const fileLinkCellVal = attRow2.getCell(5).value;
    const expectedRelativeDownloadPath = `/admin/api/v1/files/${sampleFileId}?download=1`;
    const expectedFullDownloadUrl = `${originUrl}${expectedRelativeDownloadPath}`;
    assert.equal(typeof fileLinkCellVal, 'object', '文件名（点击下载）列必须为超链接对象');
    assert.equal(fileLinkCellVal.text, '企业甲-DSA整机证明材料.zip');
    assert.equal(fileLinkCellVal.hyperlink, expectedFullDownloadUrl);
    assert.equal(attRow2.getCell(5).numFmt, '@');
    assert.equal(attRow2.getCell(8).value, expectedFullDownloadUrl);
    assert.equal(attRow2.getCell(8).numFmt, '@');

    // ========================================================================
    // 从磁盘读回《高端医疗装备产品征集表-部件侧.xlsx》并逐项断言
    // ========================================================================
    const partWb = new ExcelJS.Workbook();
    await partWb.xlsx.readFile(partFilePath);

    const partSheetNames = partWb.worksheets.map((ws) => ws.name);
    assert.deepEqual(
      partSheetNames,
      [SUMMARY_SHEET_NAME, ATTACHMENT_SHEET_NAME],
      '部件侧工作簿工作表名称顺序不符',
    );

    const partSummaryWs = partWb.getWorksheet(SUMMARY_SHEET_NAME);
    const partAttWs = partWb.getWorksheet(ATTACHMENT_SHEET_NAME);

    const partSummaryMerged = countMergedCells(partSummaryWs);
    const partAttMerged = countMergedCells(partAttWs);
    assert.equal(partSummaryMerged, 0, '部件侧「数据汇总」必须零合并单元格');
    assert.equal(partAttMerged, 0, '部件侧「附件索引」必须零合并单元格');

    const partHeaders = readRowHeaders(partSummaryWs);
    assert.equal(partHeaders.length, 16, '部件侧「数据汇总」表头必须严格为 16 列');
    assert.deepEqual(
      partHeaders,
      [...PART_SUMMARY_COLUMNS],
      '部件侧「数据汇总」16 列表头必须与原表第 2 行规范逐字完全一致',
    );

    const partDataRowCount = partSummaryWs.rowCount - 1;
    assert.equal(
      partDataRowCount,
      1,
      `部件侧「数据汇总」明细行（不含表头）必须严格为 1 行（绝不混入整机 A 的配套子表单），实际为 ${partDataRowCount} 行`,
    );

    verifySummaryTextColumnsFormatting(partSummaryWs, 1);

    const partRow2 = partSummaryWs.getRow(2);
    assert.equal(partRow2.getCell(1).value, 3, '部件侧唯一明细行提交编号必须为 3');
    assert.equal(partRow2.getCell(4).value, '企业甲');
    assert.equal(partRow2.getCell(6).value, '13800138000');
    assert.equal(partRow2.getCell(6).numFmt, '@');
    assert.equal(partRow2.getCell(7).value, '光子计数探测器模块');
    assert.equal(partRow2.getCell(8).value, '关键零部件');
    assert.equal(partRow2.getCell(9).value, '光子计数螺旋CT整机');
    assert.equal(partRow2.getCell(10).value, '0012');
    assert.equal(partRow2.getCell(16).value, "'=SUM(1,2)");

    const partAttHeaders = readRowHeaders(partAttWs);
    assert.deepEqual(partAttHeaders, [...MEDICAL_ATTACHMENT_COLUMNS]);
    const partAttDataRows = partAttWs.rowCount - 1;
    assert.equal(partAttDataRows, 0, '部件侧「附件索引」明细行（不含表头）必须严格为 0 行');

    const report = {
      ok: true,
      verifiedAt: new Date().toISOString(),
      normalizedViaValidateSubmissionPayload: true,
      outputDir: outDir,
      zipArchiveName: zipEntries[0].archiveName,
      workbooks: {
        whole: {
          filePath: wholeFilePath,
          byteSize: fs.statSync(wholeFilePath).size,
          sheets: wholeSheetNames,
          mergedCellCount: wholeSummaryMerged + wholeAttMerged,
          headerColumnCount: wholeHeaders.length,
          headersExactMatchRow2Spec: true,
          summaryDataRowCount: wholeDataRowCount,
          rows: wholeRowsSnapshot.map((r) => ({
            seq: r.seq,
            enterprise: r.enterprise,
            productName: r.productName,
            productType: r.productType,
            category: r.category,
            techItem: r.techItem,
            phonePreservedAsText: r.phone === '13800138000' && r.phoneNumFmt === '@',
          })),
          attachmentDataRowCount: wholeAttDataRows,
          attachmentEnterprise: attRow2.getCell(3).value,
          attachmentHyperlink: fileLinkCellVal.hyperlink,
        },
        part: {
          filePath: partFilePath,
          byteSize: fs.statSync(partFilePath).size,
          sheets: partSheetNames,
          mergedCellCount: partSummaryMerged + partAttMerged,
          headerColumnCount: partHeaders.length,
          headersExactMatchRow2Spec: true,
          summaryDataRowCount: partDataRowCount,
          wholeSubformsExcluded: true,
          rows: [
            {
              seq: partRow2.getCell(1).value,
              enterprise: partRow2.getCell(4).value,
              productName: partRow2.getCell(7).value,
              category: partRow2.getCell(8).value,
              supportingMachine: partRow2.getCell(9).value,
              techItem: partRow2.getCell(10).value,
              phonePreservedAsText:
                partRow2.getCell(6).value === '13800138000' && partRow2.getCell(6).numFmt === '@',
            },
          ],
          attachmentDataRowCount: partAttDataRows,
        },
      },
      formattingChecks: {
        allTextColumnsNumFmtAt: true,
        phoneStoredAsString: true,
        leadingZeroCode0012Preserved: true,
        multilineWrapTextEnabled: true,
        formulaInjectionNeutralizedAsPlainString: true,
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await vite.close();
  }
}

main().catch((err) => {
  console.error('[verify-enterprise-a-export] FAILED:', err);
  process.exitCode = 1;
});
