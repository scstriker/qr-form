import { Zip, ZipPassThrough } from 'fflate';
import type {
  AdminSubmissionRow,
  FieldSchema,
  FormTemplate,
  SubmissionAttachmentItem,
} from '../../../shared/schema-types';

export const MAX_EXCEL_CELL_CHARS = 32_000;
export const ZIP_ENTRY_OVERHEAD_BYTES = 128;
export const ZIP_EOCD_OVERHEAD_BYTES = 22;
export const ZIP_MAX_VOLUME_BYTES = 250_000_000;
export const SUMMARY_SHEET_NAME = '数据汇总' as const;
export const ATTACHMENT_SHEET_NAME = '附件索引' as const;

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
  wrapText?: boolean;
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
  return new TextEncoder().encode(str).byteLength;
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

function getActiveSortedRows(rows: readonly AdminSubmissionRow[]): AdminSubmissionRow[] {
  return rows
    .filter((row) => row.status !== 'deleted')
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.seq - b.row.seq || a.index - b.index)
    .map((item) => item.row);
}

function getFieldFilesSorted(
  files: readonly SubmissionAttachmentItem[] | undefined,
  fieldId: string,
): SubmissionAttachmentItem[] {
  if (!files || files.length === 0) return [];
  return files
    .map((file, index) => ({ file, index }))
    .filter((item) => item.file.fieldId === fieldId)
    .sort((a, b) => (a.file.ordinal - b.file.ordinal) || (a.index - b.index))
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
      return (a.file.ordinal - b.file.ordinal) || (a.index - b.index);
    })
    .map((item) => item.file);
}

function resolveOptionLabel(field: FieldSchema, rawValue: string): string {
  if (!field.options || field.options.length === 0) return rawValue;
  const matched = field.options.find((opt) => opt.value === rawValue);
  return matched ? matched.label : rawValue;
}

function resolveRawPrimaryLabel(template: FormTemplate, row: AdminSubmissionRow): string {
  const primaryField =
    template.fields.find((f) => f.isPrimaryLabel) ??
    template.fields.find((f) => f.type === 'text');

  if (!primaryField) return '';
  const raw = row.answers[primaryField.id];
  if (raw == null) return '';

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

function formatSizeKB(sizeBytes: number): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return 0;
  const kb = Math.round((sizeBytes / 1024) * 100) / 100;
  return kb > 0 ? kb : 0.01;
}

/**
 * Builds a single dual-sheet Excel workbook model (`数据汇总` + `附件索引`).
 * Never splits or shards rows across multiple workbooks regardless of row count.
 */
export function buildDualSheetModel(
  template: FormTemplate,
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
): DualSheetWorkbookModel {
  const normalizedOrigin = (originUrl ?? '').trim().replace(/\/+$/, '');
  const activeRows = getActiveSortedRows(rows);

  const fieldMap = new Map<string, FieldSchema>();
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
        case 'text':
        case 'date':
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
        const downloadUrl = `${normalizedOrigin}/admin/api/v1/files/${encodeURIComponent(cleanFileId)}?download=1`;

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

export function buildZipArchiveEntries(
  template: FormTemplate,
  rows: readonly AdminSubmissionRow[],
): ZipArchiveEntry[] {
  const activeRows = getActiveSortedRows(rows);
  const fieldMap = new Map<string, FieldSchema>();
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
  const slug = options?.slug ?? 'itei-form';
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
 * Streams files into a single ZIP archive using `fflate`'s `ZipPassThrough` (STORE / compression method 0),
 * avoiding double-compression CPU/memory spikes on PDF/JPG/PNG/WebP attachments.
 */
export async function createPassThroughZipBytes(
  files: readonly PassThroughZipInputFile[],
): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    const zip = new Zip((err, data, final) => {
      if (err) {
        reject(err);
        return;
      }
      if (data && data.byteLength > 0) {
        chunks.push(data);
        totalLength += data.byteLength;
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
          entry.mtime = year < 1980 ? new Date(1980, 0, 1) : year > 2099 ? new Date(2099, 11, 31) : file.mtime;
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
