import type {
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  FormTemplate,
} from '../../shared/schema-types';
import {
  ATTACHMENT_SHEET_NAME,
  SUMMARY_SHEET_NAME,
  ZIP_MAX_VOLUME_BYTES,
  buildDualSheetModel,
  buildZipArchiveEntries,
  createPassThroughZipBytes,
  formatBeijingDateCompact,
  planZipVolumes,
  sanitizeArchiveSegment,
  type PassThroughZipInputFile,
} from './utils/export-core';

const EXPORT_PAGE_LIMIT = 100;
const ATTACHMENT_FETCH_CONCURRENCY = 3;
const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ZIP_MIME_TYPE = 'application/zip';

export interface FetchActiveSubmissionsOptions {
  query?: string;
  fetchImpl?: typeof fetch;
  onProgress?: (msg: string) => void;
}

export interface ExportWorkbookXlsxParams {
  template: FormTemplate;
  slug: string;
  query?: string;
  onProgress?: (msg: string) => void;
  originUrl?: string;
  fetchImpl?: typeof fetch;
  downloadImpl?: (bytes: Uint8Array, fileName: string, mimeType: string) => void;
}

export interface ExportAttachmentsZipParams {
  template: FormTemplate;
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
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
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
 * Paginates active submissions pinning `maxSeq` from page 1 across all subsequent cursor pages.
 */
export async function fetchAllActiveSubmissionsForExport(
  options?: FetchActiveSubmissionsOptions,
): Promise<AdminSubmissionRow[]> {
  const fetcher = options?.fetchImpl ?? fetch;
  const trimmedQuery = options?.query?.trim() ?? '';

  const collectedBySeq = new Map<number, AdminSubmissionRow>();
  let cursor: number | null = null;
  let pinnedMaxSeq: number | null = null;
  let pageIndex = 0;

  while (true) {
    const params = new URLSearchParams();
    params.set('status', 'active');
    params.set('limit', String(EXPORT_PAGE_LIMIT));
    if (trimmedQuery.length > 0) params.set('q', trimmedQuery);
    if (pageIndex > 0 && pinnedMaxSeq !== null) params.set('maxSeq', String(pinnedMaxSeq));
    if (cursor !== null) params.set('cursor', String(cursor));

    const res = await fetcher(`/admin/api/v1/submissions?${params.toString()}`, {
      credentials: 'same-origin',
    });
    if (!res.ok) {
      throw new Error(`错误：拉取导出数据失败（HTTP ${res.status}）`);
    }

    const payload = (await res.json()) as AdminSubmissionsListResponse;
    if (pageIndex === 0) {
      pinnedMaxSeq = payload.maxSeq;
    }

    for (const row of payload.items ?? []) {
      if (row.status === 'active' && (pinnedMaxSeq === null || row.seq <= pinnedMaxSeq)) {
        collectedBySeq.set(row.seq, row);
      }
    }

    pageIndex += 1;
    options?.onProgress?.(`已读取 ${collectedBySeq.size} 条记录`);

    if (payload.nextCursor === null || (payload.items ?? []).length === 0) {
      break;
    }
    cursor = payload.nextCursor;
  }

  return Array.from(collectedBySeq.values()).sort((a, b) => a.seq - b.seq);
}

function estimateColumnWidth(headerText: string, minWidth = 14, maxWidth = 42): number {
  let visualLen = 4;
  for (let i = 0; i < headerText.length; i += 1) {
    visualLen += headerText.charCodeAt(i) > 0x7f ? 2.1 : 1.1;
  }
  return Math.min(maxWidth, Math.max(minWidth, Math.ceil(visualLen)));
}

/**
 * Dynamically imports `exceljs` and builds ONE single dual-sheet `.xlsx` (`数据汇总` + `附件索引`).
 */
export async function generateDualSheetXlsxBytes(
  template: FormTemplate,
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

  // Sheet 1: 数据汇总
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

  // Sheet 2: 附件索引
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
          `/admin/api/v1/files/${encodeURIComponent(entry.fileId)}?download=1`,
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
