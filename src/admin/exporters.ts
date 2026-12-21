import { adminApiBase } from './api';
import type {
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  SubmissionStatus,
} from '../../shared/schema-types';
import {
  ATTACHMENT_SHEET_NAME,
  HOSPITAL_EXCEL_FILENAME,
  PART_EXCEL_FILENAME,
  SUMMARY_SHEET_NAME,
  WHOLE_EXCEL_FILENAME,
  ZIP_MAX_VOLUME_BYTES,
  buildDualSheetModel,
  buildMedicalWorkbookModel,
  buildMedicalZipArchiveEntries,
  buildZipArchiveEntries,
  createPassThroughZipBytes,
  formatBeijingDateCompact,
  parseMedicalEnterpriseType,
  planZipVolumes,
  sanitizeArchiveSegment,
  type BuildMedicalWorkbookOptions,
  type LegacyTemplateLike,
  type MedicalEnterpriseType,
  type PassThroughZipInputFile,
} from './utils/export-core';

const EXPORT_PAGE_LIMIT = 100;
const ATTACHMENT_FETCH_CONCURRENCY = 3;
const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ZIP_MIME_TYPE = 'application/zip';

export type EnterpriseTypeFilter = 'all' | MedicalEnterpriseType;

export interface FetchMatchingSubmissionsOptions {
  status?: SubmissionStatus;
  q?: string;
  query?: string;
  enterpriseType?: EnterpriseTypeFilter;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  fetchImpl?: typeof fetch;
}

export interface ExportMedicalSideExcelOptions {
  status?: SubmissionStatus;
  q?: string;
  query?: string;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  originUrl?: string;
  fetchImpl?: typeof fetch;
  downloadImpl?: (bytes: Uint8Array, fileName: string, mimeType: string) => void;
}

export interface ExportMedicalSideExcelResult {
  side: MedicalEnterpriseType;
  fileName:
    | typeof WHOLE_EXCEL_FILENAME
    | typeof PART_EXCEL_FILENAME
    | typeof HOSPITAL_EXCEL_FILENAME;
  submissionCount: number;
  rowCount: number;
  attachmentCount: number;
}

export interface ExportAttachmentsZipVolumesOptions {
  slug?: string;
  status?: SubmissionStatus;
  q?: string;
  query?: string;
  enterpriseType?: EnterpriseTypeFilter;
  maxVolumeBytes?: number;
  date?: string | number | Date;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  fetchImpl?: typeof fetch;
  downloadImpl?: (bytes: Uint8Array, fileName: string, mimeType: string) => void;
}

export interface ExportAttachmentsZipVolumesResult {
  volumeCount: number;
  fileCount: number;
}

export interface FetchActiveSubmissionsOptions {
  query?: string;
  fetchImpl?: typeof fetch;
  onProgress?: (msg: string) => void;
}

export interface ExportWorkbookXlsxParams {
  template: LegacyTemplateLike;
  slug: string;
  query?: string;
  onProgress?: (msg: string) => void;
  originUrl?: string;
  fetchImpl?: typeof fetch;
  downloadImpl?: (bytes: Uint8Array, fileName: string, mimeType: string) => void;
}

export interface ExportAttachmentsZipParams {
  template: LegacyTemplateLike;
  slug: string;
  query?: string;
  onProgress?: (msg: string) => void;
  maxVolumeBytes?: number;
  fetchImpl?: typeof fetch;
  downloadImpl?: (bytes: Uint8Array, fileName: string, mimeType: string) => void;
}

function resolveDefaultOriginUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://form.sensor-cloud.org';
}

function triggerBrowserBlobDownload(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof Blob === 'undefined'
  ) {
    return;
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15_000);
}

/**
 * 跨页快照锚定拉取匹配的答卷记录：
 * - 支持 `status`（默认 `'active'`）、`q` 关键词、`enterpriseType`（`'all' | 'whole' | 'part'`）及 `signal`
 * - 第 1 页锚定 `maxSeq` 并在后续全部 `cursor` 分页请求中透传 `maxSeq`，防止导出中途新增提交导致游标错位或重行
 */
export async function fetchAllMatchingSubmissions(
  options?: FetchMatchingSubmissionsOptions,
): Promise<AdminSubmissionRow[]> {
  const fetcher = options?.fetchImpl ?? fetch;
  const targetStatus: SubmissionStatus = options?.status ?? 'active';
  const trimmedQuery = (options?.q ?? options?.query ?? '').trim();
  const enterpriseType = options?.enterpriseType ?? 'all';

  const collectedBySeq = new Map<number, AdminSubmissionRow>();
  const seenCursors = new Set<number>();
  let cursor: number | null = null;
  let pinnedMaxSeq: number | null = null;
  let pageIndex = 0;

  while (true) {
    const params = new URLSearchParams();
    params.set('status', targetStatus);
    params.set('limit', String(EXPORT_PAGE_LIMIT));
    if (trimmedQuery.length > 0) {
      params.set('q', trimmedQuery);
    }
    if (
      enterpriseType === 'whole' ||
      enterpriseType === 'part' ||
      enterpriseType === 'hospital'
    ) {
      params.set('enterpriseType', enterpriseType);
    }
    if (pageIndex > 0 && pinnedMaxSeq !== null) {
      params.set('maxSeq', String(pinnedMaxSeq));
    }
    if (cursor !== null) {
      params.set('cursor', String(cursor));
    }

    const reqInit: RequestInit = options?.signal
      ? { credentials: 'same-origin', signal: options.signal }
      : { credentials: 'same-origin' };

    const res = await fetcher(`${adminApiBase()}/submissions?${params.toString()}`, reqInit);
    if (!res.ok) {
      throw new Error(`错误：拉取导出数据失败（HTTP ${res.status}）`);
    }

    const payload = (await res.json()) as AdminSubmissionsListResponse;
    const pageItems = payload.items ?? [];

    if (pageIndex === 0) {
      if (typeof payload.maxSeq === 'number' && Number.isFinite(payload.maxSeq)) {
        pinnedMaxSeq = Math.trunc(payload.maxSeq);
      } else if (pageItems.length > 0) {
        pinnedMaxSeq = pageItems.reduce(
          (max, item) => (item.seq > max ? item.seq : max),
          pageItems[0]!.seq,
        );
      }
    }

    for (const row of pageItems) {
      if (row.status !== targetStatus) continue;
      if (pinnedMaxSeq !== null && row.seq > pinnedMaxSeq) continue;
      if (
        enterpriseType === 'whole' ||
        enterpriseType === 'part' ||
        enterpriseType === 'hospital'
      ) {
        if (parseMedicalEnterpriseType(row.answers) !== enterpriseType) continue;
      }
      collectedBySeq.set(row.seq, row);
    }

    pageIndex += 1;
    options?.onProgress?.(`已读取 ${collectedBySeq.size} 条记录`);

    if (
      payload.nextCursor === null ||
      payload.nextCursor === undefined ||
      pageItems.length === 0 ||
      seenCursors.has(payload.nextCursor)
    ) {
      break;
    }
    seenCursors.add(payload.nextCursor);
    cursor = payload.nextCursor;
  }

  return Array.from(collectedBySeq.values()).sort((a, b) => a.seq - b.seq);
}

export async function fetchAllActiveSubmissionsForExport(
  options?: FetchActiveSubmissionsOptions,
): Promise<AdminSubmissionRow[]> {
  return fetchAllMatchingSubmissions({
    status: 'active',
    q: options?.query,
    fetchImpl: options?.fetchImpl,
    onProgress: options?.onProgress,
  });
}

function estimateColumnWidth(headerText: string, minWidth = 14, maxWidth = 44): number {
  const lines = headerText.split('\n');
  let maxVisual = 4;
  for (const line of lines) {
    let lineLen = 4;
    for (let i = 0; i < line.length; i += 1) {
      lineLen += line.charCodeAt(i) > 0x7f ? 2.1 : 1.1;
    }
    if (lineLen > maxVisual) {
      maxVisual = lineLen;
    }
  }
  return Math.min(maxWidth, Math.max(minWidth, Math.ceil(maxVisual)));
}

/**
 * 动态按需加载 `exceljs`，按 `side`（`'whole'` 整机侧 / `'part'` 部件侧）生成独立双表 `.xlsx` 二进制：
 * - Sheet 1 `'数据汇总'` + Sheet 2 `'附件索引'`，零合并单元格
 * - 除 `提交编号`（整数）与 `文件大小（KB）`（数值）外，手机号、前导零编码、多行技术指标及公式前缀文本一律显式写入 `numFmt = '@'` 字符串单元格
 * - 表头与多行文本列全部开启 `wrapText: true`
 */
export async function generateMedicalSideXlsxBytes(
  side: MedicalEnterpriseType,
  rows: readonly AdminSubmissionRow[],
  origin: string,
  options?: BuildMedicalWorkbookOptions,
): Promise<Uint8Array> {
  const model = buildMedicalWorkbookModel(side, rows, origin, options);

  const ExcelJSImport = await import('exceljs');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ExcelJS = (ExcelJSImport as any).default ?? ExcelJSImport;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ITEIForm';
  workbook.created = new Date();

  const headerFill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF4F7FA' },
  } as const;
  const headerFont = {
    bold: true,
    size: 11,
    color: { argb: 'FF044470' },
  } as const;
  const headerBorder = {
    bottom: { style: 'medium', color: { argb: 'FF0080CC' } },
  } as const;

  // Sheet 1: 数据汇总（16 列，绝不合并任何单元格）
  const summaryWs = workbook.addWorksheet(SUMMARY_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const fixedWidthsWhole = [10, 22, 22, 28, 14, 16, 26, 16, 16];
  const fixedWidthsPart = [10, 22, 22, 28, 14, 16, 26, 16, 26];
  const fixedWidthsHospital = [
    8, 28, 20, 14, 18, 18, 34, 28, 22, 24, 34, 38, 24, 10, 22, 22,
  ];
  const baseWidths =
    side === 'whole'
      ? fixedWidthsWhole
      : side === 'part'
        ? fixedWidthsPart
        : fixedWidthsHospital;

  summaryWs.columns = model.summarySheet.columns.map((colTitle, idx) => ({
    header: colTitle,
    key: `med_col_${idx}`,
    width: baseWidths[idx] ?? estimateColumnWidth(colTitle, 24, 42),
  }));

  const summaryHeaderRow = summaryWs.getRow(1);
  summaryHeaderRow.height = 56;
  model.summarySheet.columns.forEach((colTitle, idx) => {
    const hCell = summaryHeaderRow.getCell(idx + 1);
    hCell.numFmt = '@';
    hCell.value = colTitle;
    hCell.fill = headerFill;
    hCell.font = headerFont;
    hCell.border = headerBorder;
    hCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  });

  for (const sRow of model.summarySheet.rows) {
    const excelRow = summaryWs.addRow([]);
    sRow.cells.forEach((descriptor, colIdx) => {
      const excelCell = excelRow.getCell(colIdx + 1);
      if (descriptor.kind === 'number') {
        excelCell.value =
          typeof descriptor.value === 'number' && Number.isFinite(descriptor.value)
            ? descriptor.value
            : null;
        excelCell.alignment = { vertical: 'top', horizontal: 'right' };
      } else {
        excelCell.numFmt = '@';
        excelCell.value = descriptor.richText
          ? { richText: descriptor.richText }
          : String(descriptor.value ?? '');
        excelCell.alignment = {
          vertical: 'top',
          horizontal: 'left',
          wrapText: Boolean(descriptor.wrapText),
        };
      }
    });
  }

  if (side === 'hospital') {
    const buffer = await workbook.xlsx.writeBuffer();
    return new Uint8Array(buffer as ArrayBuffer);
  }

  // Sheet 2: 附件索引（8 列，仅含本侧本批答卷关联附件）
  const attachmentWs = workbook.addWorksheet(ATTACHMENT_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const attachmentColWidths = [10, 22, 28, 26, 32, 20, 16, 56];
  attachmentWs.columns = model.attachmentSheet.columns.map((colTitle, idx) => ({
    header: colTitle,
    key: `med_att_${idx}`,
    width: attachmentColWidths[idx] ?? 22,
  }));

  const attHeaderRow = attachmentWs.getRow(1);
  attHeaderRow.height = 26;
  model.attachmentSheet.columns.forEach((colTitle, idx) => {
    const hCell = attHeaderRow.getCell(idx + 1);
    hCell.numFmt = '@';
    hCell.value = colTitle;
    hCell.fill = headerFill;
    hCell.font = headerFont;
    hCell.border = headerBorder;
    hCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  });

  for (const attRow of model.attachmentSheet.rows) {
    const excelRow = attachmentWs.addRow([]);

    // 1. 提交编号 (integer)
    const c1 = excelRow.getCell(1);
    c1.value = attRow.seq;
    c1.alignment = { vertical: 'middle', horizontal: 'right' };

    // 2. 回执号 ('@')
    const c2 = excelRow.getCell(2);
    c2.numFmt = '@';
    c2.value = attRow.receipt;

    // 3. 企业名称 ('@')
    const c3 = excelRow.getCell(3);
    c3.numFmt = '@';
    c3.value = attRow.enterpriseName;

    // 4. 产品名称 ('@')
    const c4 = excelRow.getCell(4);
    c4.numFmt = '@';
    c4.value = attRow.productRichText ? { richText: attRow.productRichText } : attRow.productName;

    // 5. 文件名（点击下载） (clickable hyperlink, '@')
    const c5 = excelRow.getCell(5);
    c5.numFmt = '@';
    c5.value = {
      text: attRow.fileName,
      hyperlink: attRow.downloadUrl,
    };
    c5.font = { color: { argb: 'FF006BB0' }, underline: true };

    // 6. 文件类型 ('@')
    const c6 = excelRow.getCell(6);
    c6.numFmt = '@';
    c6.value = attRow.mimeType;

    // 7. 文件大小（KB） (number)
    const c7 = excelRow.getCell(7);
    c7.value = attRow.sizeKB;
    c7.alignment = { vertical: 'middle', horizontal: 'right' };

    // 8. 下载链接 ('@')
    const c8 = excelRow.getCell(8);
    c8.numFmt = '@';
    c8.value = attRow.downloadUrl;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

async function exportMedicalSideExcelInternal(
  side: MedicalEnterpriseType,
  options?: ExportMedicalSideExcelOptions,
): Promise<ExportMedicalSideExcelResult> {
  const targetStatus: SubmissionStatus = options?.status ?? 'active';
  const includeDeleted = targetStatus === 'deleted';
  const sideLabel = side === 'whole' ? '整机侧' : side === 'part' ? '部件侧' : '医院侧';

  options?.onProgress?.(`正在读取${sideLabel}提交记录...`);
  const rows = await fetchAllMatchingSubmissions({
    status: targetStatus,
    q: options?.q ?? options?.query,
    enterpriseType: side,
    signal: options?.signal,
    onProgress: options?.onProgress,
    fetchImpl: options?.fetchImpl,
  });

  const originUrl = options?.originUrl ?? resolveDefaultOriginUrl();
  const model = buildMedicalWorkbookModel(side, rows, originUrl, { includeDeleted });

  options?.onProgress?.(`正在生成 ${model.fileName}...`);
  const bytes = await generateMedicalSideXlsxBytes(side, rows, originUrl, {
    includeDeleted,
  });

  const downloader = options?.downloadImpl ?? triggerBrowserBlobDownload;
  downloader(bytes, model.fileName, XLSX_MIME_TYPE);

  return {
    side,
    fileName: model.fileName,
    submissionCount: model.submissionCount,
    rowCount: model.summarySheet.rows.length,
    attachmentCount: model.attachmentSheet.rows.length,
  };
}

/**
 * 拉取整机侧记录（`enterpriseType=whole` + `maxSeq` 快照锚定）并触发下载 `高端医疗装备产品征集表-整机侧.xlsx`
 */
export async function exportWholeSideExcel(
  options?: ExportMedicalSideExcelOptions,
): Promise<ExportMedicalSideExcelResult> {
  return exportMedicalSideExcelInternal('whole', options);
}

/**
 * 拉取部件侧记录（`enterpriseType=part` + `maxSeq` 快照锚定）并触发下载 `高端医疗装备产品征集表-部件侧.xlsx`
 */
export async function exportPartSideExcel(
  options?: ExportMedicalSideExcelOptions,
): Promise<ExportMedicalSideExcelResult> {
  return exportMedicalSideExcelInternal('part', options);
}

/**
 * 拉取医院侧临床需求调研记录（`enterpriseType=hospital` + `maxSeq` 快照锚定）并触发下载 `高端医疗装备需求调研表.xlsx`
 */
export async function exportHospitalSideExcel(
  options?: ExportMedicalSideExcelOptions,
): Promise<ExportMedicalSideExcelResult> {
  return exportMedicalSideExcelInternal('hospital', options);
}

/**
 * 按筛选条件拉取医疗装备记录，保留每份企业上传的原始 `.zip` 文件本身（绝不解包展开），
 * 按 `{至少3位补零提交编号}_{净化后企业名称}_{净化后原文件名}` 命名，使用 `fflate` `ZipPassThrough`
 * （压缩方法 `0`）按单卷 `<= 250,000,000` 字节自动分卷下载，并在卷间及时释放内存缓冲。
 */
export async function exportAttachmentsZipVolumes(
  options?: ExportAttachmentsZipVolumesOptions,
): Promise<ExportAttachmentsZipVolumesResult> {
  const fetcher = options?.fetchImpl ?? fetch;
  const downloader = options?.downloadImpl ?? triggerBrowserBlobDownload;
  const targetStatus: SubmissionStatus = options?.status ?? 'active';
  const enterpriseType: EnterpriseTypeFilter = options?.enterpriseType ?? 'all';

  const rows = await fetchAllMatchingSubmissions({
    status: targetStatus,
    q: options?.q ?? options?.query,
    enterpriseType,
    signal: options?.signal,
    onProgress: options?.onProgress,
    fetchImpl: fetcher,
  });

  const entries = buildMedicalZipArchiveEntries(rows, {
    side: enterpriseType,
    includeDeleted: targetStatus === 'deleted',
    onlyMedical: true,
  });

  if (entries.length === 0) {
    return { volumeCount: 0, fileCount: 0 };
  }

  const volumes = planZipVolumes(
    entries,
    options?.maxVolumeBytes ?? ZIP_MAX_VOLUME_BYTES,
    {
      slug: options?.slug ?? '高端医疗装备产品征集',
      date: options?.date,
    },
  );

  for (let volIdx = 0; volIdx < volumes.length; volIdx += 1) {
    const vol = volumes[volIdx]!;
    const fetchedSlots: Array<PassThroughZipInputFile | undefined> = new Array(
      vol.entries.length,
    );
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < vol.entries.length) {
        const currentIdx = nextIdx;
        nextIdx += 1;
        const entry = vol.entries[currentIdx]!;
        options?.onProgress?.(
          `第 ${vol.volumeIndex}/${vol.totalVolumes} 卷：下载附件 ${currentIdx + 1}/${vol.entries.length}`,
        );

        const reqInit: RequestInit = options?.signal
          ? { credentials: 'same-origin', signal: options.signal }
          : { credentials: 'same-origin' };

        const res = await fetcher(
          `${adminApiBase()}/files/${encodeURIComponent(entry.fileId)}?download=1`,
          reqInit,
        );
        if (!res.ok) {
          throw new Error(`错误：下载附件 ${entry.originalName} 失败（HTTP ${res.status}）`);
        }

        // 保留企业原始上传的 .zip 二进制本身，绝不解包展开
        const rawBytes = new Uint8Array(await res.arrayBuffer());
        fetchedSlots[currentIdx] = {
          archiveName: entry.archiveName,
          data: rawBytes,
        };
      }
    };

    const workers = Array.from(
      { length: Math.min(ATTACHMENT_FETCH_CONCURRENCY, vol.entries.length) },
      () => worker(),
    );
    await Promise.all(workers);

    const readyVolumeFiles: PassThroughZipInputFile[] = [];
    for (let i = 0; i < fetchedSlots.length; i += 1) {
      const slot = fetchedSlots[i];
      if (slot) {
        readyVolumeFiles.push(slot);
      }
      fetchedSlots[i] = undefined;
    }

    options?.onProgress?.(`正在打包第 ${vol.volumeIndex}/${vol.totalVolumes} 卷 ZIP`);
    let zipBytes: Uint8Array | null = await createPassThroughZipBytes(readyVolumeFiles);

    // 释放单文件缓冲区引用，降低多卷导出内存峰值
    readyVolumeFiles.length = 0;

    downloader(zipBytes, vol.fileName, ZIP_MIME_TYPE);
    zipBytes = null;

    if (!options?.downloadImpl && volIdx + 1 < volumes.length) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 150);
      });
    }
  }

  return {
    volumeCount: volumes.length,
    fileCount: entries.length,
  };
}

// ============================================================================
// Transitional v2.1 Exports (kept so unmodified Batch-2 callers compile cleanly)
// ============================================================================

export async function generateDualSheetXlsxBytes(
  template: LegacyTemplateLike,
  rows: readonly AdminSubmissionRow[],
  originUrl: string,
): Promise<Uint8Array> {
  const model = buildDualSheetModel(template, rows, originUrl);

  const ExcelJSImport = await import('exceljs');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ExcelJS = (ExcelJSImport as any).default ?? ExcelJSImport;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ITEIForm';
  workbook.created = new Date();

  const headerFill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF4F7FA' },
  } as const;
  const headerFont = {
    bold: true,
    size: 11,
    color: { argb: 'FF044470' },
  } as const;
  const headerBorder = {
    bottom: { style: 'medium', color: { argb: 'FF0080CC' } },
  } as const;

  const summaryWs = workbook.addWorksheet(SUMMARY_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  summaryWs.columns = model.summarySheet.columns.map((colTitle, idx) => ({
    header: colTitle,
    key: `col_${idx}`,
    width:
      idx === 0
        ? 10
        : idx === 1
          ? 22
          : idx === 2 || idx === 3
            ? 24
            : estimateColumnWidth(colTitle, 16, 40),
  }));

  const summaryHeaderRow = summaryWs.getRow(1);
  summaryHeaderRow.height = 24;
  model.summarySheet.columns.forEach((colTitle, idx) => {
    const hCell = summaryHeaderRow.getCell(idx + 1);
    hCell.numFmt = '@';
    hCell.value = colTitle;
    hCell.fill = headerFill;
    hCell.font = headerFont;
    hCell.border = headerBorder;
    hCell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  for (const sRow of model.summarySheet.rows) {
    const excelRow = summaryWs.addRow([]);
    sRow.cells.forEach((descriptor, colIdx) => {
      const excelCell = excelRow.getCell(colIdx + 1);
      if (descriptor.kind === 'number') {
        excelCell.value =
          typeof descriptor.value === 'number' && Number.isFinite(descriptor.value)
            ? descriptor.value
            : null;
        excelCell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        excelCell.numFmt = '@';
        excelCell.value =
          descriptor.value === null || descriptor.value === undefined
            ? ''
            : String(descriptor.value);
        excelCell.alignment = descriptor.wrapText
          ? { vertical: 'top', horizontal: 'left', wrapText: true }
          : { vertical: 'middle', horizontal: 'left' };
      }
    });
  }

  const attachmentWs = workbook.addWorksheet(ATTACHMENT_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const attachmentColWidths = [12, 24, 28, 22, 12, 34, 22, 16, 56];
  attachmentWs.columns = model.attachmentSheet.columns.map((colTitle, idx) => ({
    header: colTitle,
    key: `att_col_${idx}`,
    width: attachmentColWidths[idx] ?? 20,
  }));

  const attHeaderRow = attachmentWs.getRow(1);
  attHeaderRow.height = 24;
  model.attachmentSheet.columns.forEach((colTitle, idx) => {
    const hCell = attHeaderRow.getCell(idx + 1);
    hCell.numFmt = '@';
    hCell.value = colTitle;
    hCell.fill = headerFill;
    hCell.font = headerFont;
    hCell.border = headerBorder;
    hCell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  for (const attRow of model.attachmentSheet.rows) {
    const excelRow = attachmentWs.addRow([]);
    excelRow.getCell(1).value = attRow.seq;
    excelRow.getCell(2).numFmt = '@';
    excelRow.getCell(2).value = attRow.receipt;
    excelRow.getCell(3).numFmt = '@';
    excelRow.getCell(3).value = attRow.primaryLabel;
    excelRow.getCell(4).numFmt = '@';
    excelRow.getCell(4).value = attRow.fieldLabel;
    excelRow.getCell(5).value = attRow.attachmentIndex;

    const linkCell = excelRow.getCell(6);
    linkCell.value = {
      text: attRow.fileName,
      hyperlink: attRow.downloadUrl,
    };
    linkCell.font = { color: { argb: 'FF006BB0' }, underline: true };

    excelRow.getCell(7).numFmt = '@';
    excelRow.getCell(7).value = attRow.mimeType;
    excelRow.getCell(8).value = attRow.sizeKB;
    excelRow.getCell(9).numFmt = '@';
    excelRow.getCell(9).value = attRow.downloadUrl;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

export async function exportWorkbookXlsx(params: ExportWorkbookXlsxParams): Promise<{
  rowCount: number;
  attachmentCount: number;
  fileName: string;
}> {
  const rows = await fetchAllActiveSubmissionsForExport({
    query: params.query,
    fetchImpl: params.fetchImpl,
    onProgress: params.onProgress,
  });

  params.onProgress?.('正在生成双表 Excel 文件');
  const originUrl = params.originUrl ?? resolveDefaultOriginUrl();
  const model = buildDualSheetModel(params.template, rows, originUrl);
  const bytes = await generateDualSheetXlsxBytes(params.template, rows, originUrl);

  const safeSlug = sanitizeArchiveSegment(params.slug || 'itei-form', 60);
  const dateStr = formatBeijingDateCompact();
  const fileName = `${safeSlug}_数据汇总_${dateStr}.xlsx`;

  const downloader = params.downloadImpl ?? triggerBrowserBlobDownload;
  downloader(bytes, fileName, XLSX_MIME_TYPE);

  return {
    rowCount: model.summarySheet.rows.length,
    attachmentCount: model.attachmentSheet.rows.length,
    fileName,
  };
}

export async function exportAttachmentsZip(params: ExportAttachmentsZipParams): Promise<{
  volumeCount: number;
  fileCount: number;
}> {
  const fetcher = params.fetchImpl ?? fetch;
  const downloader = params.downloadImpl ?? triggerBrowserBlobDownload;

  const rows = await fetchAllActiveSubmissionsForExport({
    query: params.query,
    fetchImpl: fetcher,
    onProgress: params.onProgress,
  });

  const entries = buildZipArchiveEntries(params.template, rows);
  if (entries.length === 0) {
    return { volumeCount: 0, fileCount: 0 };
  }

  const volumes = planZipVolumes(entries, params.maxVolumeBytes ?? ZIP_MAX_VOLUME_BYTES, {
    slug: params.slug,
  });

  for (const vol of volumes) {
    const fetchedFiles: PassThroughZipInputFile[] = new Array(vol.entries.length);
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < vol.entries.length) {
        const currentIdx = nextIdx;
        nextIdx += 1;
        const entry = vol.entries[currentIdx]!;
        params.onProgress?.(
          `第 ${vol.volumeIndex}/${vol.totalVolumes} 卷：下载附件 ${currentIdx + 1}/${vol.entries.length}`,
        );
        const res = await fetcher(
          `${adminApiBase()}/files/${encodeURIComponent(entry.fileId)}?download=1`,
          { credentials: 'same-origin' },
        );
        if (!res.ok) {
          throw new Error(`错误：下载附件 ${entry.originalName} 失败（HTTP ${res.status}）`);
        }
        const buf = await res.arrayBuffer();
        fetchedFiles[currentIdx] = {
          archiveName: entry.archiveName,
          data: new Uint8Array(buf),
        };
      }
    };

    const workers = Array.from(
      { length: Math.min(ATTACHMENT_FETCH_CONCURRENCY, vol.entries.length) },
      () => worker(),
    );
    await Promise.all(workers);

    params.onProgress?.(`正在打包第 ${vol.volumeIndex}/${vol.totalVolumes} 卷 ZIP`);
    const zipBytes = await createPassThroughZipBytes(fetchedFiles);
    downloader(zipBytes, vol.fileName, ZIP_MIME_TYPE);
  }

  return {
    volumeCount: volumes.length,
    fileCount: entries.length,
  };
}
