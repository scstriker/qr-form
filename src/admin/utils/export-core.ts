import type { ScriptMap, ScriptRange } from '../../../shared/schema-types';
import { textRuns } from '../../../shared/scripts';
import type { RichText } from 'exceljs';
import { adminApiBase } from '../api';
import type {
  AdminSubmissionRow,
  SubmissionAttachmentItem,
} from '../../../shared/schema-types';

export const MAX_EXCEL_CELL_CHARS = 32_000;
export const ZIP_ENTRY_OVERHEAD_BYTES = 128;
export const ZIP_EOCD_OVERHEAD_BYTES = 22;
export const ZIP_MAX_VOLUME_BYTES = 250_000_000;
export const SUMMARY_SHEET_NAME = '数据汇总' as const;
export const ATTACHMENT_SHEET_NAME = '附件索引' as const;

export const WHOLE_EXCEL_FILENAME = '高端医疗装备产品征集表-整机侧.xlsx' as const;
export const PART_EXCEL_FILENAME = '高端医疗装备产品征集表-部件侧.xlsx' as const;
export const HOSPITAL_EXCEL_FILENAME = '高端医疗装备需求调研表.xlsx' as const;

export type MedicalEnterpriseType = 'whole' | 'part' | 'hospital';

export const HOSPITAL_DEMAND_KEYS = [
  'equipmentName',
  'targetDisease',
  'currentOrigin',
  'brandAndYear',
  'existingProblems',
  'futureRequirements',
  'willingToTrial',
] as const;

export const HOSPITAL_DEMAND_COLUMNS = [
  '您认为哪些高端医疗装备还需要攻关（一个装备按照一行填写）',
  '解决何种重大疾病？',
  '您当前使用的装备是进口还是国产',
  '品牌及装机年份',
  '该装备存在哪些问题',
  '对未来攻关的高端医疗装备具体功能和性能要求',
  '装备攻关后是否愿意在临床上试用及推广',
] as const;

/**
 * 医院侧导出《高端医疗装备需求调研表.xlsx》列头：
 * 前 13 列（A1:M1）与原表《高端医疗装备需求调研表.xlsx》Sheet1 第 1 行逐字逐列 100% 一致，
 * 第 14~16 列（N1:P1）附加提交编号、回执号与提交时间（北京时间）供溯源审计。
 */
export const HOSPITAL_SUMMARY_COLUMNS = [
  '序号',
  '所在单位',
  '临床科室',
  '专家姓名',
  '职务职称',
  '联系电话',
  ...HOSPITAL_DEMAND_COLUMNS,
  '提交编号',
  '回执号',
  '提交时间（北京时间）',
] as const;

export const MEDICAL_TECH_KEYS = [
  'techItem',
  'indicator',
  'intl',
  'domestic',
  'goal2030',
  'goal2035',
  'evidence',
] as const;

export type MedicalTechFieldKey = (typeof MEDICAL_TECH_KEYS)[number];

/**
 * 原表第 2 行已核实的 7 项技术内容精确列头常量（整机侧与部件侧完全一致，含精确换行符 `\n`）
 */
export const MEDICAL_TECH_COLUMNS = [
  '主要产品/技术',
  '指标名称\n（参数必须是核心技术指标）',
  '国际当前\n先进指标水平\n（国家+机构，产品）\n必须是企业的产品，有型号，已备案',
  '国内当前指标水平\n（机构，产品/样机）',
  '阶段性目标（2030）',
  '最终目标（2035）',
  '证明材料\n（链接，截图）',
] as const;

export const WHOLE_SUMMARY_COLUMNS = [
  '提交编号',
  '回执号',
  '提交时间（北京时间）',
  '企业名称',
  '填报人姓名',
  '手机号',
  '产品名称',
  '产品类型',
  '所属环节',
  ...MEDICAL_TECH_COLUMNS,
] as const;

export const PART_SUMMARY_COLUMNS = [
  '提交编号',
  '回执号',
  '提交时间（北京时间）',
  '企业名称',
  '填报人姓名',
  '手机号',
  '产品名称',
  '所属环节',
  '配套整机',
  ...MEDICAL_TECH_COLUMNS,
] as const;

export const MEDICAL_ATTACHMENT_COLUMNS = [
  '提交编号',
  '回执号',
  '企业名称',
  '产品名称',
  '文件名（点击下载）',
  '文件类型',
  '文件大小（KB）',
  '下载链接',
] as const;

export type MedicalAttachmentSheetColumns = [
  '提交编号',
  '回执号',
  '企业名称',
  '产品名称',
  '文件名（点击下载）',
  '文件类型',
  '文件大小（KB）',
  '下载链接',
];

const BEIJING_UTC_OFFSET_MS = 8 * 3600 * 1000;
const EPOCH_SECONDS_THRESHOLD = 1e11;

// eslint-disable-next-line no-control-regex
const OOXML_ILLEGAL_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const FORMULA_INJECTION_TRIGGER_RE = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;
// eslint-disable-next-line no-control-regex
const ARCHIVE_ILLEGAL_CHARS_RE = /[\/\\:*?"<>|\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]+/g;
const WINDOWS_RESERVED_BASENAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export type ExcelCellValue = string | number | null;

export interface SummaryCellDescriptor {
  key: string;
  column: string;
  kind: 'number' | 'string';
  value: ExcelCellValue;
  richText?: RichText[];
  wrapText?: boolean;
}

export interface MedicalSummarySheetRow {
  seq: number;
  receipt: string;
  submittedAt: string;
  enterpriseName: string;
  contactName: string;
  phone: string;
  productName: string;
  values: ExcelCellValue[];
  cells: SummaryCellDescriptor[];
}

export interface MedicalAttachmentIndexRow {
  seq: number;
  receipt: string;
  enterpriseName: string;
  productName: string;
  productRichText?: RichText[];
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sizeKB: number;
  downloadUrl: string;
  values: [number, string, string, string, string, string, number, string];
}

export interface MedicalWorkbookModel {
  side: MedicalEnterpriseType;
  fileName:
    | typeof WHOLE_EXCEL_FILENAME
    | typeof PART_EXCEL_FILENAME
    | typeof HOSPITAL_EXCEL_FILENAME;
  submissionCount: number;
  summarySheet: {
    name: typeof SUMMARY_SHEET_NAME;
    columns: string[];
    rows: MedicalSummarySheetRow[];
  };
  attachmentSheet: {
    name: typeof ATTACHMENT_SHEET_NAME;
    columns: MedicalAttachmentSheetColumns;
    rows: MedicalAttachmentIndexRow[];
  };
}

export interface BuildMedicalWorkbookOptions {
  /** 默认为 false（自动过滤 status === 'deleted'）；导出回收站视图时可显式传 true */
  includeDeleted?: boolean;
}

export interface MedicalZipArchiveEntry {
  archiveName: string;
  seq: number;
  receipt: string;
  attachmentIndex: number;
  enterpriseName: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface BuildMedicalZipEntriesOptions {
  side?: 'all' | MedicalEnterpriseType;
  includeDeleted?: boolean;
  /** 若为 true，严格只打包 answers.enterpriseType 为 'whole' | 'part' 的医疗装备记录 */
  onlyMedical?: boolean;
}

// Structural types kept locally for v2.1 compatibility without coupling to shared/template symbols
export interface LegacyFieldOptionLike {
  label: string;
  value: string;
}

export interface LegacyFieldSchemaLike {
  id: string;
  label: string;
  type: string;
  excelColumn: string;
  options?: readonly LegacyFieldOptionLike[];
  isPrimaryLabel?: boolean;
}

export interface LegacyTemplateLike {
  templateId?: string;
  defaultSlug?: string;
  title?: string;
  fields: readonly LegacyFieldSchemaLike[];
}

export interface SummarySheetRow {
  seq: number;
  submittedAt: string;
  receipt: string;
  previousReceipt: string;
  fieldValues: Record<string, ExcelCellValue>;
  values: ExcelCellValue[];
  cells: SummaryCellDescriptor[];
}

export type AttachmentSheetColumns = [
  '答卷序号',
  '回执号',
  '企业主标识',
  '所属字段',
  '附件序号',
  '文件名（点击下载）',
  '文件类型',
  '文件大小（KB）',
  '原始下载链接',
];

export interface AttachmentIndexRow {
  seq: number;
  receipt: string;
  primaryLabel: string;
  fieldId: string;
  fieldLabel: string;
  attachmentIndex: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sizeKB: number;
  downloadUrl: string;
  values: [number, string, string, string, number, string, string, number, string];
}

export interface DualSheetWorkbookModel {
  summarySheet: {
    name: typeof SUMMARY_SHEET_NAME;
    columns: string[];
    rows: SummarySheetRow[];
  };
  attachmentSheet: {
    name: typeof ATTACHMENT_SHEET_NAME;
    columns: AttachmentSheetColumns;
    rows: AttachmentIndexRow[];
  };
}

export interface ZipArchiveEntry {
  archiveName: string;
  seq: number;
  receipt: string;
  attachmentIndex: number;
  primaryLabel: string;
  fieldId: string;
  fieldLabel: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ZipVolumeEntryInput {
  archiveName?: string;
  sizeBytes: number;
}

export interface PlanZipVolumesOptions {
  slug?: string;
  date?: string | number | Date;
}

export interface ZipVolumePlan<T extends ZipVolumeEntryInput = ZipArchiveEntry> {
  volumeIndex: number;
  totalVolumes: number;
  fileName: string;
  entries: T[];
  estimatedBytes: number;
  rawPayloadBytes: number;
}

export interface PassThroughZipInputFile {
  archiveName: string;
  data: Uint8Array;
  mtime?: Date;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function stripUnpairedSurrogates(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str.charAt(i) + str.charAt(i + 1);
        i += 1;
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += str.charAt(i);
    }
  }
  return out;
}

function sliceSafeUtf16(str: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (str.length <= maxChars) return str;
  const lastCode = str.charCodeAt(maxChars - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return str.slice(0, maxChars - 1);
  }
  return str.slice(0, maxChars);
}

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, leading whitespace + formula,
 * or leading `\t`/`\r`), strips OOXML-illegal control bytes, and caps at 32,000 chars.
 */
export function sanitizeExcelText(val: string): string {
  if (val == null) return '';
  const raw = typeof val === 'string' ? val : String(val);
  if (raw.length === 0) return '';

  let cleaned = stripUnpairedSurrogates(raw.replace(OOXML_ILLEGAL_CTRL_RE, ''));
  if (cleaned.length === 0) return '';

  if (FORMULA_INJECTION_TRIGGER_RE.test(cleaned)) {
    cleaned = `'${cleaned}`;
  }

  if (cleaned.length > MAX_EXCEL_CELL_CHARS) {
    cleaned = sliceSafeUtf16(cleaned, MAX_EXCEL_CELL_CHARS);
  }

  return cleaned;
}

export function formatBeijingTime(epochSecondsOrMs: number): string {
  if (!Number.isFinite(epochSecondsOrMs)) return '';
  const epochMs =
    Math.abs(epochSecondsOrMs) < EPOCH_SECONDS_THRESHOLD
      ? epochSecondsOrMs * 1000
      : epochSecondsOrMs;

  const shifted = new Date(Math.trunc(epochMs) + BEIJING_UTC_OFFSET_MS);
  if (!Number.isFinite(shifted.getTime())) return '';

  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = pad2(shifted.getUTCMonth() + 1);
  const dd = pad2(shifted.getUTCDate());
  const hh = pad2(shifted.getUTCHours());
  const mi = pad2(shifted.getUTCMinutes());
  const ss = pad2(shifted.getUTCSeconds());

  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function formatBeijingDateCompact(input?: string | number | Date): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (/^\d{8}$/.test(trimmed)) return trimmed;
    const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
    if (isoDateMatch) {
      return `${isoDateMatch[1]}${isoDateMatch[2]}${isoDateMatch[3]}`;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return formatBeijingTime(parsed).slice(0, 10).replace(/-/g, '');
    }
  } else if (input instanceof Date) {
    if (Number.isFinite(input.getTime())) {
      return formatBeijingTime(input.getTime()).slice(0, 10).replace(/-/g, '');
    }
  } else if (typeof input === 'number' && Number.isFinite(input)) {
    return formatBeijingTime(input).slice(0, 10).replace(/-/g, '');
  }

  return formatBeijingTime(Date.now()).slice(0, 10).replace(/-/g, '');
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function parseMedicalEnterpriseType(
  answers: unknown,
): MedicalEnterpriseType | null {
  if (!isPlainRecord(answers)) return null;
  const raw = answers.enterpriseType;
  if (raw === 'whole' || raw === 'part' || raw === 'hospital') {
    return raw;
  }
  return null;
}

function pickRecordString(
  record: Record<string, unknown> | null | undefined,
  candidateKeys: readonly string[],
): string {
  if (!record) return '';
  for (const key of candidateKeys) {
    const val = record[key];
    if (typeof val === 'string') {
      return val;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return '';
}

function extractEnterpriseNameRaw(answers: Record<string, unknown>): string {
  // 企业侧入库键为 'enterprise'，医院侧为 'hospitalName'，向后兼容别名仅作降级兜底
  return pickRecordString(answers, [
    'enterprise',
    'hospitalName',
    'enterpriseName',
    'companyName',
  ]);
}

function extractContactNameRaw(answers: Record<string, unknown>): string {
  return pickRecordString(answers, [
    'contactName',
    'reporterName',
    'submitterName',
    'fillerName',
    'applicantName',
    'name',
  ]);
}

function extractPhoneRaw(answers: Record<string, unknown>): string {
  return pickRecordString(answers, [
    'phone',
    'contactPhone',
    'mobile',
    'phoneNumber',
    'tel',
  ]);
}

function extractProductNameRaw(answers: Record<string, unknown>): string {
  return pickRecordString(answers, ['productName']);
}

function extractProductTypeRaw(answers: Record<string, unknown>): string {
  return pickRecordString(answers, ['productType', 'wholeProductType']);
}

function extractCategoryRaw(record: Record<string, unknown>): string {
  return pickRecordString(record, ['category', 'partCategory', 'linkCategory']);
}

function extractSupportingMachineRaw(answers: Record<string, unknown>): string {
  return pickRecordString(answers, ['supportingMachine', 'targetMachine', 'hostMachine']);
}

// Keep the existing sanitized string for searches, legacy callers and formula protection.
function excelRuns(raw: string, ranges?: ScriptRange[]): RichText[] | undefined {
  if (!ranges?.length) return undefined;
  const safe = sanitizeExcelText(raw);
  const prefixed = safe === "'" + raw;
  if (!prefixed && safe !== raw) return undefined;
  const runs: RichText[] = prefixed ? [{ text: "'" }] : [];
  for (const { text, script } of textRuns(raw, ranges)) {
    runs.push(script ? { text, font: { vertAlign: script === 'sup' ? 'superscript' : 'subscript' } } : { text });
  }
  return runs;
}

function buildTechCellDescriptors(
  techObj: Record<string, unknown> | null,
  prefix: string,
  scripts?: ScriptMap,
): SummaryCellDescriptor[] {
  return MEDICAL_TECH_KEYS.map((techKey, idx) => {
    const column = MEDICAL_TECH_COLUMNS[idx]!;
    const rawVal = techObj ? pickRecordString(techObj, [techKey]) : '';
    return {
      key: techKey,
      column,
      kind: 'string',
      value: sanitizeExcelText(rawVal),
      richText: excelRuns(rawVal, scripts?.[prefix + '.' + techKey]),
      wrapText: true,
    };
  });
}

function getSortedSubmissionRows(
  rows: readonly AdminSubmissionRow[],
  includeDeleted = false,
): AdminSubmissionRow[] {
  return rows
    .filter((row) => includeDeleted || row.status !== 'deleted')
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.seq - b.row.seq || a.index - b.index)
    .map((item) => item.row);
}

function sortAttachmentsByOrdinal(
  files: readonly SubmissionAttachmentItem[] | undefined,
): SubmissionAttachmentItem[] {
  if (!files || files.length === 0) return [];
  return files
    .map((file, index) => ({ file, index }))
    .sort((a, b) => a.file.ordinal - b.file.ordinal || a.index - b.index)
    .map((item) => item.file);
}

function formatSizeKB(sizeBytes: number): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return 0;
  const kb = Math.round((sizeBytes / 1024) * 100) / 100;
  return kb > 0 ? kb : 0.01;
}

/**
 * 构建高端医疗装备征集独立双表工作簿模型（`side === 'whole'` 整机侧 / `side === 'part'` 部件侧）：
 * - 整机侧：仅纳入 `answers.enterpriseType === 'whole'` 记录，先写 1 行整机自身，再按 `subforms` 顺序逐行展开配套部件，逐行重复提交与产品信息，零合并单元格；附件索引仅含整机侧关联附件且每份附件仅 1 行。
 * - 部件侧：仅纳入 `answers.enterpriseType === 'part'` 独立部件记录（绝不混入整机配套 `subforms`），每份答卷 1 行；附件索引仅含独立部件侧关联附件。
 * - 自动忽略无 `enterpriseType` 的旧版 v2.1 历史演示记录。
 */
export function buildMedicalWorkbookModel(
  side: MedicalEnterpriseType,
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
  options?: BuildMedicalWorkbookOptions,
): MedicalWorkbookModel {
  const normalizedOrigin = (originUrl ?? '').trim().replace(/\/+$/, '');
  const sortedRows = getSortedSubmissionRows(rows, options?.includeDeleted ?? false);
  const qualifyingRows = sortedRows.filter(
    (row) => parseMedicalEnterpriseType(row.answers) === side,
  );

  const summaryColumns: string[] =
    side === 'whole'
      ? [...WHOLE_SUMMARY_COLUMNS]
      : side === 'part'
        ? [...PART_SUMMARY_COLUMNS]
        : [...HOSPITAL_SUMMARY_COLUMNS];

  const attachmentColumns: MedicalAttachmentSheetColumns = [
    ...MEDICAL_ATTACHMENT_COLUMNS,
  ];

  const summaryRows: MedicalSummarySheetRow[] = [];
  const attachmentRows: MedicalAttachmentIndexRow[] = [];
  let hospitalRowIndex = 0;

  for (const row of qualifyingRows) {
    const answers = isPlainRecord(row.answers) ? row.answers : {};
    const seq = Math.trunc(row.seq);
    const receipt = sanitizeExcelText(row.receipt ?? '');
    const submittedAt = sanitizeExcelText(formatBeijingTime(row.submittedAt));
    const enterpriseName = sanitizeExcelText(extractEnterpriseNameRaw(answers));
    const contactName = sanitizeExcelText(extractContactNameRaw(answers));
    const phone = sanitizeExcelText(extractPhoneRaw(answers));
    const scripts = answers.scripts as ScriptMap | undefined;
    const productName = sanitizeExcelText(extractProductNameRaw(answers));
    const productRichText = excelRuns(extractProductNameRaw(answers), scripts?.productName);

    if (side === 'hospital') {
      const hospitalName = sanitizeExcelText(
        pickRecordString(answers, ['hospitalName', 'enterprise']),
      );
      const department = sanitizeExcelText(pickRecordString(answers, ['department']));
      const expertName = sanitizeExcelText(
        pickRecordString(answers, ['expertName', 'contactName']),
      );
      const title = sanitizeExcelText(pickRecordString(answers, ['title']));
      const rawDemands = Array.isArray(answers.demands) ? answers.demands : [];

      for (const [index, rawDemand] of rawDemands.entries()) {
        if (!isPlainRecord(rawDemand)) continue;
        hospitalRowIndex += 1;
        const equipmentName = sanitizeExcelText(
          pickRecordString(rawDemand, ['equipmentName']),
        );
        const demandCells: SummaryCellDescriptor[] = HOSPITAL_DEMAND_KEYS.map(
          (dKey, dIdx) => ({
            key: dKey,
            column: HOSPITAL_DEMAND_COLUMNS[dIdx]!,
            kind: 'string',
            value: sanitizeExcelText(pickRecordString(rawDemand, [dKey])),
            richText: excelRuns(pickRecordString(rawDemand, [dKey]), scripts?.['demands.' + index + '.' + dKey]),
            wrapText:
              dKey !== 'currentOrigin' && dKey !== 'willingToTrial',
          }),
        );

        const cells: SummaryCellDescriptor[] = [
          { key: 'rowOrder', column: '序号', kind: 'number', value: hospitalRowIndex },
          {
            key: 'hospitalName',
            column: '所在单位',
            kind: 'string',
            value: hospitalName,
            wrapText: true,
          },
          {
            key: 'department',
            column: '临床科室',
            kind: 'string',
            value: department,
            wrapText: true,
          },
          { key: 'expertName', column: '专家姓名', kind: 'string', value: expertName },
          {
            key: 'title',
            column: '职务职称',
            kind: 'string',
            value: title,
            wrapText: true,
          },
          { key: 'phone', column: '联系电话', kind: 'string', value: phone },
          ...demandCells,
          { key: 'seq', column: '提交编号', kind: 'number', value: seq },
          { key: 'receipt', column: '回执号', kind: 'string', value: receipt },
          {
            key: 'submittedAt',
            column: '提交时间（北京时间）',
            kind: 'string',
            value: submittedAt,
          },
        ];

        summaryRows.push({
          seq,
          receipt,
          submittedAt,
          enterpriseName: hospitalName,
          contactName: expertName,
          phone,
          productName: equipmentName,
          values: cells.map((c) => c.value),
          cells,
        });
      }
      continue;
    }

    if (side === 'whole') {
      const productType = sanitizeExcelText(extractProductTypeRaw(answers));
      const wholeTechRecord = isPlainRecord(answers.whole) ? answers.whole : answers;

      const buildWholeLine = (
        linkCategoryText: string,
        techSource: Record<string, unknown> | null,
        prefix: string,
      ): MedicalSummarySheetRow => {
        const baseCells: SummaryCellDescriptor[] = [
          { key: 'seq', column: '提交编号', kind: 'number', value: seq },
          { key: 'receipt', column: '回执号', kind: 'string', value: receipt },
          {
            key: 'submittedAt',
            column: '提交时间（北京时间）',
            kind: 'string',
            value: submittedAt,
          },
          {
            key: 'enterprise',
            column: '企业名称',
            kind: 'string',
            value: enterpriseName,
            wrapText: true,
          },
          { key: 'contactName', column: '填报人姓名', kind: 'string', value: contactName },
          { key: 'phone', column: '手机号', kind: 'string', value: phone },
          {
            key: 'productName',
            column: '产品名称',
            kind: 'string',
            value: productName,
            richText: productRichText,
            wrapText: true,
          },
          { key: 'productType', column: '产品类型', kind: 'string', value: productType },
          {
            key: 'category',
            column: '所属环节',
            kind: 'string',
            value: sanitizeExcelText(linkCategoryText),
          },
          ...buildTechCellDescriptors(techSource, prefix, scripts),
        ];

        return {
          seq,
          receipt,
          submittedAt,
          enterpriseName,
          contactName,
          phone,
          productName,
          values: baseCells.map((c) => c.value),
          cells: baseCells,
        };
      };

      // 1. 先写 1 行整机自身（所属环节 = '整机'）
      summaryRows.push(buildWholeLine('整机', wholeTechRecord, 'whole'));

      // 2. 再按 answers.subforms 数组添加顺序为每个配套部件各写 1 行（逐行重复公共信息，不合并单元格）
      if (Array.isArray(answers.subforms)) {
        for (const [index, rawSub] of answers.subforms.entries()) {
          if (!isPlainRecord(rawSub)) continue;
          const subCategory = extractCategoryRaw(rawSub);
          summaryRows.push(buildWholeLine(subCategory, rawSub, 'subforms.' + index));
        }
      }
    } else {
      // side === 'part'：每份独立部件答卷严格占 1 行
      const category = sanitizeExcelText(extractCategoryRaw(answers));
      const supportingMachine = sanitizeExcelText(extractSupportingMachineRaw(answers));
      const partTechRecord = isPlainRecord(answers.part) ? answers.part : answers;

      const cells: SummaryCellDescriptor[] = [
        { key: 'seq', column: '提交编号', kind: 'number', value: seq },
        { key: 'receipt', column: '回执号', kind: 'string', value: receipt },
        {
          key: 'submittedAt',
          column: '提交时间（北京时间）',
          kind: 'string',
          value: submittedAt,
        },
        {
          key: 'enterprise',
          column: '企业名称',
          kind: 'string',
          value: enterpriseName,
          wrapText: true,
        },
        { key: 'contactName', column: '填报人姓名', kind: 'string', value: contactName },
        { key: 'phone', column: '手机号', kind: 'string', value: phone },
        {
          key: 'productName',
          column: '产品名称',
          kind: 'string',
          value: productName,
          richText: productRichText,
          wrapText: true,
        },
        { key: 'category', column: '所属环节', kind: 'string', value: category },
        {
          key: 'supportingMachine',
          column: '配套整机',
          kind: 'string',
          value: supportingMachine,
          richText: excelRuns(extractSupportingMachineRaw(answers), scripts?.supportingMachine),
          wrapText: true,
        },
        ...buildTechCellDescriptors(partTechRecord, 'part', scripts),
      ];

      summaryRows.push({
        seq,
        receipt,
        submittedAt,
        enterpriseName,
        contactName,
        phone,
        productName,
        values: cells.map((c) => c.value),
        cells,
      });
    }

    // Sheet 2 ('附件索引')：仅含本侧本批答卷关联的附件，每份附件只占 1 行
    const sortedFiles = sortAttachmentsByOrdinal(row.files);
    for (const file of sortedFiles) {
      const fileName = sanitizeExcelText(
        file.originalName && file.originalName.trim().length > 0 ? file.originalName : '未命名.zip',
      );
      const mimeType = sanitizeExcelText(file.mimeType || 'application/zip');
      const sizeKB = formatSizeKB(file.sizeBytes);
      const cleanFileId = (file.fileId ?? '').replace(OOXML_ILLEGAL_CTRL_RE, '').trim();
      const downloadUrl = `${normalizedOrigin}${adminApiBase()}/files/${encodeURIComponent(cleanFileId)}?download=1`;

      attachmentRows.push({
        seq,
        receipt,
        enterpriseName,
        productName,
        productRichText,
        fileId: file.fileId,
        fileName,
        mimeType,
        sizeBytes: file.sizeBytes,
        sizeKB,
        downloadUrl,
        values: [
          seq,
          receipt,
          enterpriseName,
          productName,
          fileName,
          mimeType,
          sizeKB,
          downloadUrl,
        ],
      });
    }
  }

  return {
    side,
    fileName:
      side === 'whole'
        ? WHOLE_EXCEL_FILENAME
        : side === 'part'
          ? PART_EXCEL_FILENAME
          : HOSPITAL_EXCEL_FILENAME,
    submissionCount: qualifyingRows.length,
    summarySheet: {
      name: SUMMARY_SHEET_NAME,
      columns: summaryColumns,
      rows: summaryRows,
    },
    attachmentSheet: {
      name: ATTACHMENT_SHEET_NAME,
      columns: attachmentColumns,
      rows: attachmentRows,
    },
  };
}

export function buildWholeWorkbookModel(
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
  options?: BuildMedicalWorkbookOptions,
): MedicalWorkbookModel {
  return buildMedicalWorkbookModel('whole', rows, originUrl, options);
}

export function buildPartWorkbookModel(
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
  options?: BuildMedicalWorkbookOptions,
): MedicalWorkbookModel {
  return buildMedicalWorkbookModel('part', rows, originUrl, options);
}

export function buildHospitalWorkbookModel(
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
  options?: BuildMedicalWorkbookOptions,
): MedicalWorkbookModel {
  return buildMedicalWorkbookModel('hospital', rows, originUrl, options);
}

function splitNameAndExtension(name: string): { stem: string; ext: string } {
  const match = /^(.*?)(\.[A-Za-z0-9]{1,8})$/.exec(name);
  if (!match || match[1] === undefined || match[2] === undefined || match[1].length === 0) {
    return { stem: name, ext: '' };
  }
  return { stem: match[1], ext: match[2] };
}

export function sanitizeArchiveSegment(input: string, maxChars = 100): string {
  if (maxChars <= 0) return '未命名';
  const raw = input == null ? '' : stripUnpairedSurrogates(String(input));

  let cleaned = raw
    .replace(ARCHIVE_ILLEGAL_CHARS_RE, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._\s]+|[._\s]+$/g, '');

  if (cleaned.length === 0) return '未命名';

  const { stem: initialStem, ext } = splitNameAndExtension(cleaned);
  let stem = initialStem.replace(/[._\s]+$/g, '');
  if (stem.length === 0) {
    stem = '未命名';
  }
  if (WINDOWS_RESERVED_BASENAME_RE.test(stem)) {
    stem = `${stem}_文件`;
  }

  cleaned = `${stem}${ext}`;

  if (cleaned.length > maxChars) {
    if (ext.length > 0 && maxChars > ext.length + 1) {
      const maxStemLen = maxChars - ext.length;
      const truncatedStem = sliceSafeUtf16(stem, maxStemLen).replace(/[._\s]+$/g, '');
      cleaned = `${truncatedStem.length > 0 ? truncatedStem : sliceSafeUtf16('未命名', maxStemLen)}${ext}`;
    } else {
      cleaned = sliceSafeUtf16(cleaned, maxChars).replace(/[._\s]+$/g, '');
    }
  }

  const { stem: finalStem } = splitNameAndExtension(cleaned);
  if (cleaned.length === 0 || WINDOWS_RESERVED_BASENAME_RE.test(finalStem)) {
    return '未命名';
  }

  return cleaned;
}

export function deduplicateArchiveName(
  candidateName: string,
  usedNamesLower: Set<string>,
): string {
  const lower = candidateName.toLowerCase();
  if (!usedNamesLower.has(lower)) {
    usedNamesLower.add(lower);
    return candidateName;
  }

  const { stem, ext } = splitNameAndExtension(candidateName);
  let counter = 2;
  while (true) {
    const nextCandidate = `${stem}_(${counter})${ext}`;
    const nextLower = nextCandidate.toLowerCase();
    if (!usedNamesLower.has(nextLower)) {
      usedNamesLower.add(nextLower);
      return nextCandidate;
    }
    counter += 1;
  }
}

/**
 * 构建高端医疗装备原始附件（如企业上传的 `.zip`）归档条目清单：
 * - 单附件答卷命名为 `{至少3位补零提交编号}_{净化后企业名称}_{净化后原文件名}`（如 `001_企业甲_证明材料.zip`）
 * - 同一提交编号存在多份附件时带序号 `${seqPrefix}_${idx + 1}_${sanitizedEnterprise}_${sanitizedOriginal}`，并执行大小写不敏感去重
 * - 严格保留企业上传的原始 `.zip` 文件名与字节流，绝不展开包内条目
 */
export function buildMedicalZipArchiveEntries(
  rows: readonly AdminSubmissionRow[],
  options?: BuildMedicalZipEntriesOptions,
): MedicalZipArchiveEntry[] {
  const sortedRows = getSortedSubmissionRows(rows, options?.includeDeleted ?? false);
  const sideFilter = options?.side ?? 'all';
  const hasAnyMedicalRow = sortedRows.some(
    (row) => parseMedicalEnterpriseType(row.answers) !== null,
  );
  const enforceMedical = options?.onlyMedical ?? hasAnyMedicalRow;

  const filteredRows = sortedRows.filter((row) => {
    const side = parseMedicalEnterpriseType(row.answers);
    if (sideFilter === 'whole') return side === 'whole';
    if (sideFilter === 'part') return side === 'part';
    if (sideFilter === 'hospital') return side === 'hospital';
    if (enforceMedical) return side === 'whole' || side === 'part' || side === 'hospital';
    return true;
  });

  const usedArchiveNamesLower = new Set<string>();
  const entries: MedicalZipArchiveEntry[] = [];

  for (const row of filteredRows) {
    const sortedFiles = sortAttachmentsByOrdinal(row.files);
    if (sortedFiles.length === 0) continue;

    const answers = isPlainRecord(row.answers) ? row.answers : {};
    const seq = Math.trunc(row.seq);
    const seqPrefix = String(Math.max(0, seq)).padStart(3, '0');
    const sanitizedEnterprise = sanitizeArchiveSegment(extractEnterpriseNameRaw(answers), 60);
    const multiInSameRow = sortedFiles.length > 1;

    sortedFiles.forEach((file, idx) => {
      const attachmentIndex = idx + 1;
      const sanitizedOriginal = sanitizeArchiveSegment(file.originalName, 120);
      const rawCandidate = multiInSameRow
        ? `${seqPrefix}_${attachmentIndex}_${sanitizedEnterprise}_${sanitizedOriginal}`
        : `${seqPrefix}_${sanitizedEnterprise}_${sanitizedOriginal}`;
      const archiveName = deduplicateArchiveName(rawCandidate, usedArchiveNamesLower);

      entries.push({
        archiveName,
        seq,
        receipt: row.receipt,
        attachmentIndex,
        enterpriseName: sanitizedEnterprise,
        fileId: file.fileId,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: Math.max(0, Number.isFinite(file.sizeBytes) ? Math.trunc(file.sizeBytes) : 0),
      });
    });
  }

  return entries;
}

export function formatZipVolumeFileName(
  slug: string,
  dateCompact: string,
  volumeIndex: number,
  totalVolumes: number,
): string {
  const safeSlug = sanitizeArchiveSegment(slug || 'form', 60);
  const safeDate = formatBeijingDateCompact(dateCompact);
  if (totalVolumes <= 1) {
    return `${safeSlug}_附件汇总_${safeDate}.zip`;
  }
  return `${safeSlug}_附件汇总_${safeDate}_第${volumeIndex}卷共${totalVolumes}卷.zip`;
}

function estimateZipEntryFootprint(entry: ZipVolumeEntryInput): number {
  const payloadBytes = Math.max(
    0,
    Number.isFinite(entry.sizeBytes) ? Math.trunc(entry.sizeBytes) : 0,
  );
  const nameBytes = entry.archiveName ? utf8ByteLength(entry.archiveName) : 18;
  const headerOverhead = Math.max(ZIP_ENTRY_OVERHEAD_BYTES, 92 + 2 * nameBytes);
  return payloadBytes + headerOverhead;
}

export function planZipVolumes<T extends ZipVolumeEntryInput = ZipArchiveEntry>(
  entries: readonly T[],
  maxVolumeBytes = ZIP_MAX_VOLUME_BYTES,
  options?: PlanZipVolumesOptions,
): ZipVolumePlan<T>[] {
  if (entries.length === 0) return [];
  const cap = Math.max(1024, Math.trunc(maxVolumeBytes));

  const buckets: { entries: T[]; estimatedBytes: number; rawPayloadBytes: number }[] = [];
  let current: { entries: T[]; estimatedBytes: number; rawPayloadBytes: number } | null = null;

  for (const entry of entries) {
    const footprint = estimateZipEntryFootprint(entry);
    const rawBytes = Math.max(0, Number.isFinite(entry.sizeBytes) ? Math.trunc(entry.sizeBytes) : 0);

    if (!current || (current.entries.length > 0 && current.estimatedBytes + footprint > cap)) {
      current = {
        entries: [entry],
        estimatedBytes: ZIP_EOCD_OVERHEAD_BYTES + footprint,
        rawPayloadBytes: rawBytes,
      };
      buckets.push(current);
    } else {
      current.entries.push(entry);
      current.estimatedBytes += footprint;
      current.rawPayloadBytes += rawBytes;
    }
  }

  const totalVolumes = buckets.length;
  const slug = options?.slug ?? '高端医疗装备产品征集';
  const dateCompact = formatBeijingDateCompact(options?.date);

  return buckets.map((bucket, idx) => ({
    volumeIndex: idx + 1,
    totalVolumes,
    fileName: formatZipVolumeFileName(slug, dateCompact, idx + 1, totalVolumes),
    entries: bucket.entries,
    estimatedBytes: bucket.estimatedBytes,
    rawPayloadBytes: bucket.rawPayloadBytes,
  }));
}

/**
 * Streams files into a single ZIP archive using dynamically imported `fflate`'s `ZipPassThrough`
 * (STORE / compression method 0), preserving uploaded `.zip` containers intact without re-compression.
 */
export async function createPassThroughZipBytes(
  files: readonly PassThroughZipInputFile[],
): Promise<Uint8Array> {
  const { Zip, ZipPassThrough } = await import('fflate');

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    const zip = new Zip((err, data, final) => {
      if (err) {
        reject(err);
        return;
      }
      if (data && data.byteLength > 0) {
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        chunks.push(copy);
        totalLength += copy.byteLength;
      }
      if (final) {
        const merged = new Uint8Array(totalLength);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        resolve(merged);
      }
    });

    try {
      for (const file of files) {
        const entry = new ZipPassThrough(file.archiveName);
        if (file.mtime instanceof Date && Number.isFinite(file.mtime.getTime())) {
          const year = file.mtime.getFullYear();
          entry.mtime =
            year < 1980
              ? new Date(1980, 0, 1)
              : year > 2099
                ? new Date(2099, 11, 31)
                : file.mtime;
        }
        zip.add(entry);
        entry.push(file.data, true);
      }
      zip.end();
    } catch (err) {
      reject(err);
    }
  });
}

// ============================================================================
// Legacy Generic Template Export Helpers (retained for transitional compatibility)
// ============================================================================

function getFieldFilesSorted(
  files: readonly SubmissionAttachmentItem[] | undefined,
  fieldId: string,
): SubmissionAttachmentItem[] {
  if (!files || files.length === 0) return [];
  return files
    .map((file, index) => ({ file, index }))
    .filter((item) => item.file.fieldId === fieldId)
    .sort((a, b) => a.file.ordinal - b.file.ordinal || a.index - b.index)
    .map((item) => item.file);
}

function getRowFilesSorted(
  files: readonly SubmissionAttachmentItem[] | undefined,
  fieldOrderMap: ReadonlyMap<string, number>,
  fallbackOrder: number,
): SubmissionAttachmentItem[] {
  if (!files || files.length === 0) return [];
  return files
    .map((file, index) => ({ file, index }))
    .sort((a, b) => {
      const fOrdA = fieldOrderMap.get(a.file.fieldId) ?? fallbackOrder;
      const fOrdB = fieldOrderMap.get(b.file.fieldId) ?? fallbackOrder;
      if (fOrdA !== fOrdB) return fOrdA - fOrdB;
      return a.file.ordinal - b.file.ordinal || a.index - b.index;
    })
    .map((item) => item.file);
}

function resolveOptionLabel(field: LegacyFieldSchemaLike, rawValue: string): string {
  if (!field.options || field.options.length === 0) return rawValue;
  const matched = field.options.find((opt) => opt.value === rawValue);
  return matched ? matched.label : rawValue;
}

function resolveRawPrimaryLabel(template: LegacyTemplateLike, row: AdminSubmissionRow): string {
  const primaryField =
    template.fields.find((f) => f.isPrimaryLabel) ??
    template.fields.find((f) => f.type === 'text');

  if (!primaryField) return extractEnterpriseNameRaw(row.answers);
  const raw = row.answers[primaryField.id];
  if (raw == null) return extractEnterpriseNameRaw(row.answers);

  if (primaryField.type === 'radio' || primaryField.type === 'select') {
    return resolveOptionLabel(primaryField, String(raw)).trim();
  }
  if (primaryField.type === 'checkbox' && Array.isArray(raw)) {
    return raw
      .map((item) => resolveOptionLabel(primaryField, String(item)).trim())
      .filter((s) => s.length > 0)
      .join('、');
  }
  return String(raw).trim();
}

function toFiniteNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function buildDualSheetModel(
  template: LegacyTemplateLike,
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
): DualSheetWorkbookModel {
  const normalizedOrigin = (originUrl ?? '').trim().replace(/\/+$/, '');
  const activeRows = getSortedSubmissionRows(rows, false);

  const fieldMap = new Map<string, LegacyFieldSchemaLike>();
  const fieldOrderMap = new Map<string, number>();
  template.fields.forEach((field, idx) => {
    fieldMap.set(field.id, field);
    fieldOrderMap.set(field.id, idx);
  });

  const summaryColumns: string[] = [
    '序号',
    '提交时间（北京时间）',
    '回执号',
    '前序回执号',
    ...template.fields.map((field) => field.excelColumn),
  ];

  const attachmentColumns: AttachmentSheetColumns = [
    '答卷序号',
    '回执号',
    '企业主标识',
    '所属字段',
    '附件序号',
    '文件名（点击下载）',
    '文件类型',
    '文件大小（KB）',
    '原始下载链接',
  ];

  const summaryRows: SummarySheetRow[] = [];
  const attachmentRows: AttachmentIndexRow[] = [];

  for (const row of activeRows) {
    const seq = Math.trunc(row.seq);
    const submittedAt = sanitizeExcelText(formatBeijingTime(row.submittedAt));
    const receipt = sanitizeExcelText(row.receipt ?? '');
    const previousReceipt =
      row.previousReceipt == null || row.previousReceipt === ''
        ? ''
        : sanitizeExcelText(row.previousReceipt);

    const cells: SummaryCellDescriptor[] = [
      { key: 'seq', column: '序号', kind: 'number', value: seq },
      { key: 'submittedAt', column: '提交时间（北京时间）', kind: 'string', value: submittedAt },
      { key: 'receipt', column: '回执号', kind: 'string', value: receipt },
      { key: 'previousReceipt', column: '前序回执号', kind: 'string', value: previousReceipt },
    ];

    const fieldValues: Record<string, ExcelCellValue> = {};

    for (const field of template.fields) {
      const rawAnswer = row.answers[field.id];
      let cellValue: ExcelCellValue;
      let cellKind: 'number' | 'string' = 'string';
      let wrapText = false;

      switch (field.type) {
        case 'number': {
          cellKind = 'number';
          cellValue = toFiniteNumberOrNull(rawAnswer);
          break;
        }
        case 'checkbox': {
          if (Array.isArray(rawAnswer)) {
            const labels = rawAnswer
              .filter((item) => item !== null && item !== undefined && String(item) !== '')
              .map((item) => resolveOptionLabel(field, String(item)));
            cellValue = sanitizeExcelText(labels.join('、'));
          } else if (rawAnswer == null || rawAnswer === '') {
            cellValue = '';
          } else {
            cellValue = sanitizeExcelText(resolveOptionLabel(field, String(rawAnswer)));
          }
          break;
        }
        case 'radio':
        case 'select': {
          if (rawAnswer == null || rawAnswer === '') {
            cellValue = '';
          } else {
            cellValue = sanitizeExcelText(resolveOptionLabel(field, String(rawAnswer)));
          }
          break;
        }
        case 'file': {
          wrapText = true;
          const fieldFiles = getFieldFilesSorted(row.files, field.id);
          const joinedNames = fieldFiles
            .map((f) => (f.originalName ?? '').replace(/[\r\n]+/g, ' ').trim())
            .filter((name) => name.length > 0)
            .join('\n');
          cellValue = sanitizeExcelText(joinedNames);
          break;
        }
        case 'textarea': {
          wrapText = true;
          cellValue = rawAnswer == null ? '' : sanitizeExcelText(String(rawAnswer));
          break;
        }
        default: {
          cellValue = rawAnswer == null ? '' : sanitizeExcelText(String(rawAnswer));
          break;
        }
      }

      fieldValues[field.id] = cellValue;
      cells.push({
        key: field.id,
        column: field.excelColumn,
        kind: cellKind,
        value: cellValue,
        ...(wrapText ? { wrapText: true } : {}),
      });
    }

    summaryRows.push({
      seq,
      submittedAt,
      receipt,
      previousReceipt,
      fieldValues,
      values: cells.map((c) => c.value),
      cells,
    });

    const sortedRowFiles = getRowFilesSorted(row.files, fieldOrderMap, template.fields.length);
    if (sortedRowFiles.length > 0) {
      const rawPrimary = resolveRawPrimaryLabel(template, row);
      const primaryLabel = sanitizeExcelText(rawPrimary.length > 0 ? rawPrimary : '未命名');

      sortedRowFiles.forEach((file, idx) => {
        const attachmentIndex = idx + 1;
        const matchedField = fieldMap.get(file.fieldId);
        const fieldLabel = sanitizeExcelText(
          matchedField ? matchedField.label : file.fieldId || '未分类字段',
        );
        const fileName = sanitizeExcelText(
          file.originalName && file.originalName.trim().length > 0 ? file.originalName : '未命名',
        );
        const mimeType = sanitizeExcelText(file.mimeType || 'application/octet-stream');
        const sizeKB = formatSizeKB(file.sizeBytes);
        const cleanFileId = (file.fileId ?? '').replace(OOXML_ILLEGAL_CTRL_RE, '').trim();
        const downloadUrl = `${normalizedOrigin}${adminApiBase()}/files/${encodeURIComponent(cleanFileId)}?download=1`;

        attachmentRows.push({
          seq,
          receipt,
          primaryLabel,
          fieldId: file.fieldId,
          fieldLabel,
          attachmentIndex,
          fileId: file.fileId,
          fileName,
          mimeType,
          sizeBytes: file.sizeBytes,
          sizeKB,
          downloadUrl,
          values: [
            seq,
            receipt,
            primaryLabel,
            fieldLabel,
            attachmentIndex,
            fileName,
            mimeType,
            sizeKB,
            downloadUrl,
          ],
        });
      });
    }
  }

  return {
    summarySheet: {
      name: SUMMARY_SHEET_NAME,
      columns: summaryColumns,
      rows: summaryRows,
    },
    attachmentSheet: {
      name: ATTACHMENT_SHEET_NAME,
      columns: attachmentColumns,
      rows: attachmentRows,
    },
  };
}

export function buildZipArchiveEntries(
  template: LegacyTemplateLike,
  rows: readonly AdminSubmissionRow[],
): ZipArchiveEntry[] {
  const activeRows = getSortedSubmissionRows(rows, false);
  const fieldMap = new Map<string, LegacyFieldSchemaLike>();
  const fieldOrderMap = new Map<string, number>();
  template.fields.forEach((field, idx) => {
    fieldMap.set(field.id, field);
    fieldOrderMap.set(field.id, idx);
  });

  const usedArchiveNamesLower = new Set<string>();
  const entries: ZipArchiveEntry[] = [];

  for (const row of activeRows) {
    const sortedFiles = getRowFilesSorted(row.files, fieldOrderMap, template.fields.length);
    if (sortedFiles.length === 0) continue;

    const seq = Math.trunc(row.seq);
    const seqPrefix = String(Math.max(0, seq)).padStart(3, '0');
    const sanitizedPrimary = sanitizeArchiveSegment(resolveRawPrimaryLabel(template, row), 60);

    sortedFiles.forEach((file, idx) => {
      const attachmentIndex = idx + 1;
      const sanitizedOriginal = sanitizeArchiveSegment(file.originalName, 120);
      const rawCandidate = `${seqPrefix}_${attachmentIndex}_${sanitizedPrimary}_${sanitizedOriginal}`;
      const archiveName = deduplicateArchiveName(rawCandidate, usedArchiveNamesLower);
      const matchedField = fieldMap.get(file.fieldId);

      entries.push({
        archiveName,
        seq,
        receipt: row.receipt,
        attachmentIndex,
        primaryLabel: sanitizedPrimary,
        fieldId: file.fieldId,
        fieldLabel: matchedField ? matchedField.label : file.fieldId || '未分类字段',
        fileId: file.fileId,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: Math.max(0, Number.isFinite(file.sizeBytes) ? Math.trunc(file.sizeBytes) : 0),
      });
    });
  }

  return entries;
}
