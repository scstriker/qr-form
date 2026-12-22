import fontkit from '@pdf-lib/fontkit';
import {
  PDFDocument,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import type {
  MedicalSubmissionAnswers,
  ScriptMap,
  ScriptRange,
  TechnicalFields,
} from '../schema-types';
import { TECHNICAL_FIELD_DEFS } from '../template';
import { formatBeijingTimestamp } from './beijing-time';
import {
  BLANK_TEMPLATES,
  ENTERPRISE_NEW_PRODUCT_NOTE,
  HOSPITAL_COL_WEIGHTS,
  HOSPITAL_FORM_TITLE,
  HOSPITAL_TABLE_HEADERS,
  PART_CATEGORIES,
  PART_COL_WEIGHTS,
  PART_FORM_TITLE,
  PART_TABLE_HEADERS,
  WHOLE_COL_WEIGHTS,
  WHOLE_FORM_TITLE,
  WHOLE_SUBFORM_CATEGORIES,
  WHOLE_SUPPORTING_FORM_TITLE,
  WHOLE_TABLE_HEADERS,
  type BlankTemplateKind,
} from './catalog';
import {
  blockHeight,
  layoutScriptText,
  lineAdvance,
  scriptBaselineShift,
  type LaidOutLine,
} from './text-layout';

const A4_PORTRAIT = { width: 595.28, height: 841.89 };
const A4_LANDSCAPE = { width: 841.89, height: 595.28 };
const MARGIN = 22;
const CELL_PAD_X = 3;
const CELL_PAD_Y = 3;
const BODY_SIZE = 8;
const HEADER_SIZE = 7.2;
const TITLE_SIZE = 13;
const INFO_SIZE = 9;
const NAVY = rgb(0.08, 0.18, 0.36);
const GRID = rgb(0.25, 0.28, 0.32);
const HEADER_BG = rgb(0.91, 0.93, 0.96);
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.28, 0.3, 0.34);

export interface PdfAttachmentInfo {
  originalName: string;
  sizeBytes: number;
}

export interface FilledPdfInput {
  receipt: string;
  seq: number;
  submittedAt: number;
  answers: MedicalSubmissionAnswers;
  attachment?: PdfAttachmentInfo | null;
  fontBytes: Uint8Array;
}

interface CellSpec {
  text: string;
  scripts?: ScriptRange[];
  align?: 'left' | 'center';
}

interface TableRowSpec {
  cells: CellSpec[];
  minHeight?: number;
}

interface InfoLine {
  label: string;
  value: string;
  scripts?: ScriptRange[];
}

interface DrawContext {
  doc: PDFDocument;
  font: PDFFont;
}

interface FlowCursor {
  page: PDFPage;
  y: number;
  openNextPage: () => { page: PDFPage; y: number };
}

function rangesOf(scripts: ScriptMap | undefined, path: string): ScriptRange[] | undefined {
  return scripts?.[path];
}

function shiftRanges(
  ranges: ScriptRange[] | undefined,
  offset: number,
): ScriptRange[] | undefined {
  if (!ranges?.length || offset <= 0) return ranges;
  return ranges.map(([start, end, kind]) => [start + offset, end + offset, kind]);
}

function layoutLabeledLine(
  line: InfoLine,
  font: PDFFont,
  size: number,
  maxWidth: number,
): LaidOutLine[] {
  const prefix = `${line.label}：`;
  return layoutScriptText(
    `${prefix}${line.value}`,
    shiftRanges(line.scripts, prefix.length),
    font,
    size,
    maxWidth,
  );
}

function techCells(
  fields: TechnicalFields,
  scripts: ScriptMap | undefined,
  prefix: string,
): CellSpec[] {
  return TECHNICAL_FIELD_DEFS.map((def) => ({
    text: fields[def.key] ?? '',
    scripts: rangesOf(scripts, `${prefix}.${def.key}`),
  }));
}

function colWidths(weights: readonly number[], usable: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (usable * w) / sum);
  const drift = usable - widths.reduce((a, b) => a + b, 0);
  widths[widths.length - 1] += drift;
  return widths;
}

async function createDoc(fontBytes: Uint8Array): Promise<DrawContext> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // pdf-lib/fontkit CJK subsetting drops glyphs; embed the full distributable font.
  // Disable GSUB locl so ASCII/digit runs stay on cmap-mapped glyphs present in pdf-lib's /W table.
  const font = await doc.embedFont(fontBytes, { subset: false, features: { locl: false } });
  doc.setTitle('ITEIForm');
  doc.setProducer('ITEIForm');
  return { doc, font };
}

function drawWrapped(
  page: PDFPage,
  font: PDFFont,
  lines: LaidOutLine[],
  x: number,
  top: number,
  baseSize: number,
  color = INK,
  padY = CELL_PAD_Y,
): void {
  const advance = lineAdvance(baseSize);
  lines.forEach((line, idx) => {
    let cursor = x;
    const baseline = top - padY - baseSize - idx * advance;
    for (const run of line) {
      page.drawText(run.text, {
        x: cursor,
        y: baseline + scriptBaselineShift(baseSize, run.script),
        size: run.size,
        font,
        color,
      });
      cursor += run.width;
    }
  });
}

function writeFlowLines(
  cursor: FlowCursor,
  font: PDFFont,
  laid: LaidOutLine[],
  baseSize: number,
  padY: number,
  gapAfter: number,
  color = INK,
): void {
  const lineH = lineAdvance(baseSize);
  let consumed = 0;

  while (consumed < laid.length) {
    const available = cursor.y - MARGIN;
    const fit = Math.floor((available - padY * 2) / lineH);
    if (fit < 1) {
      const next = cursor.openNextPage();
      cursor.page = next.page;
      cursor.y = next.y;
      continue;
    }

    const take = Math.min(fit, laid.length - consumed);
    const slice = laid.slice(consumed, consumed + take);
    drawWrapped(cursor.page, font, slice, MARGIN, cursor.y, baseSize, color, padY);
    cursor.y -= blockHeight(take, baseSize, padY);
    consumed += take;

    if (consumed < laid.length) {
      const next = cursor.openNextPage();
      cursor.page = next.page;
      cursor.y = next.y;
    }
  }

  cursor.y -= gapAfter;
}

function layoutCell(
  cell: CellSpec,
  font: PDFFont,
  width: number,
  size: number,
): LaidOutLine[] {
  return layoutScriptText(
    cell.text,
    cell.scripts,
    font,
    size,
    Math.max(8, width - CELL_PAD_X * 2),
  );
}

function rowHeight(
  row: TableRowSpec,
  widths: number[],
  font: PDFFont,
  size: number,
): { height: number; layouts: LaidOutLine[][] } {
  const layouts = row.cells.map((cell, i) => layoutCell(cell, font, widths[i] ?? 20, size));
  const maxLines = Math.max(1, ...layouts.map((lines) => lines.length));
  const height = Math.max(row.minHeight ?? 0, blockHeight(maxLines, size, CELL_PAD_Y));
  return { height, layouts };
}

function sliceLayouts(layouts: LaidOutLine[][], start: number, count: number): LaidOutLine[][] {
  return layouts.map((lines) => lines.slice(start, start + count));
}

class LandscapeTableWriter {
  private page: PDFPage;
  private y: number;
  private readonly pageWidth = A4_LANDSCAPE.width;
  private readonly pageHeight = A4_LANDSCAPE.height;
  private readonly usable = A4_LANDSCAPE.width - MARGIN * 2;

  constructor(
    private readonly ctx: DrawContext,
    private readonly title: string,
    private readonly headers: readonly string[],
    private readonly widths: number[],
    private readonly infoLines: InfoLine[],
    private readonly notes: string[],
  ) {
    this.page = ctx.doc.addPage([this.pageWidth, this.pageHeight]);
    this.y = this.pageHeight - MARGIN;
    this.drawTitleAndInfo();
    this.ensureHeaderAndFirstLineSpace();
    this.drawHeader();
  }

  private flowCursor(): FlowCursor {
    return {
      page: this.page,
      y: this.y,
      openNextPage: () => {
        this.newPage(false);
        return { page: this.page, y: this.y };
      },
    };
  }

  private syncFromCursor(cursor: FlowCursor): void {
    this.page = cursor.page;
    this.y = cursor.y;
  }

  private drawTitleAndInfo(): void {
    const cursor = this.flowCursor();
    const titleLines = layoutScriptText(
      this.title,
      undefined,
      this.ctx.font,
      TITLE_SIZE,
      this.usable,
    );
    writeFlowLines(cursor, this.ctx.font, titleLines, TITLE_SIZE, 2, 4, NAVY);

    for (const line of this.infoLines) {
      const laid = layoutLabeledLine(line, this.ctx.font, INFO_SIZE, this.usable);
      writeFlowLines(cursor, this.ctx.font, laid, INFO_SIZE, 1, 0, INK);
    }
    this.syncFromCursor(cursor);
    if (this.infoLines.length) this.y -= 6;
  }

  private measureHeader(): {
    headerRow: TableRowSpec;
    height: number;
    layouts: LaidOutLine[][];
  } {
    const headerRow: TableRowSpec = {
      cells: this.headers.map((text) => ({ text, align: 'center' })),
      minHeight: 36,
    };
    const measured = rowHeight(headerRow, this.widths, this.ctx.font, HEADER_SIZE);
    return { headerRow, height: measured.height, layouts: measured.layouts };
  }

  private ensureHeaderAndFirstLineSpace(): void {
    const { height: headerHeight } = this.measureHeader();
    const minFirstBodySlice = blockHeight(1, BODY_SIZE, CELL_PAD_Y);
    if (this.y - MARGIN < headerHeight + minFirstBodySlice) {
      this.newPage(false);
    }
  }

  private drawHeader(): void {
    const { headerRow, layouts, height } = this.measureHeader();
    this.paintRow(headerRow, layouts, height, true);
  }

  private newPage(withHeader: boolean): void {
    this.page = this.ctx.doc.addPage([this.pageWidth, this.pageHeight]);
    this.y = this.pageHeight - MARGIN;
    if (withHeader) this.drawHeader();
  }

  writeRow(row: TableRowSpec): void {
    const measured = rowHeight(row, this.widths, this.ctx.font, BODY_SIZE);
    const maxContent = this.pageHeight - MARGIN * 2 - 48;
    if (measured.height <= this.y - MARGIN) {
      this.paintRow(row, measured.layouts, measured.height, false);
      return;
    }

    const maxLines = Math.max(1, ...measured.layouts.map((lines) => lines.length));
    let consumed = 0;
    while (consumed < maxLines) {
      const available = this.y - MARGIN;
      const lineH = lineAdvance(BODY_SIZE);
      const fit = Math.floor((available - CELL_PAD_Y * 2) / lineH);
      if (fit < 1) {
        this.newPage(true);
        continue;
      }
      const remaining = maxLines - consumed;
      const take = Math.min(fit, remaining);
      const slice = sliceLayouts(measured.layouts, consumed, take);
      const height = Math.max(
        consumed === 0 ? row.minHeight ?? 0 : 0,
        blockHeight(take, BODY_SIZE, CELL_PAD_Y),
      );
      if (height > this.y - MARGIN && height > maxContent) {
        // Fall through and still paint the slice that fits the page.
      }
      this.paintSlicedRow(row, slice, Math.min(height, this.y - MARGIN), false);
      consumed += take;
      if (consumed < maxLines) this.newPage(true);
    }
  }

  finish(): void {
    this.y -= 8;
    const cursor = this.flowCursor();
    for (const note of this.notes) {
      const laid = layoutScriptText(note, undefined, this.ctx.font, INFO_SIZE, this.usable);
      writeFlowLines(cursor, this.ctx.font, laid, INFO_SIZE, 2, 2, MUTED);
    }
    this.syncFromCursor(cursor);
  }

  private paintRow(
    row: TableRowSpec,
    layouts: LaidOutLine[][],
    height: number,
    header: boolean,
  ): void {
    this.paintSlicedRow(row, layouts, height, header);
  }

  private paintSlicedRow(
    row: TableRowSpec,
    layouts: LaidOutLine[][],
    height: number,
    header: boolean,
  ): void {
    const top = this.y;
    const bottom = top - height;
    let x = MARGIN;
    const size = header ? HEADER_SIZE : BODY_SIZE;
    row.cells.forEach((cell, i) => {
      const w = this.widths[i] ?? 20;
      if (header) {
        this.page.drawRectangle({
          x,
          y: bottom,
          width: w,
          height,
          color: HEADER_BG,
        });
      }
      this.page.drawRectangle({
        x,
        y: bottom,
        width: w,
        height,
        borderColor: GRID,
        borderWidth: 0.6,
      });
      const lines = layouts[i] ?? [];
      const textWidth = lines.reduce(
        (max, line) => Math.max(max, line.reduce((s, run) => s + run.width, 0)),
        0,
      );
      const align = cell.align ?? (header ? 'center' : 'left');
      const textX =
        align === 'center'
          ? x + Math.max(CELL_PAD_X, (w - textWidth) / 2)
          : x + CELL_PAD_X;
      drawWrapped(this.page, this.ctx.font, lines, textX, top, size, header ? NAVY : INK);
      x += w;
    });
    this.y = bottom;
  }
}

function blankInfoLines(kind: BlankTemplateKind): InfoLine[] {
  if (kind === 'hospital') {
    return [
      { label: '所在单位', value: '____________________' },
      { label: '临床科室 / 专家 / 职务职称 / 电话', value: '请按表头各列填写' },
    ];
  }
  if (kind === 'part') {
    return [
      { label: '企业名称', value: '____________________' },
      { label: '填报人', value: '__________' },
      { label: '联系电话', value: '__________' },
      { label: '配套整机', value: '____________________' },
    ];
  }
  return [
    { label: '企业名称', value: '____________________' },
    { label: '填报人', value: '__________' },
    { label: '联系电话', value: '__________' },
  ];
}

function emptyTechCells(): CellSpec[] {
  return TECHNICAL_FIELD_DEFS.map(() => ({ text: '' }));
}

function buildBlankRows(kind: BlankTemplateKind): {
  title: string;
  headers: readonly string[];
  weights: readonly number[];
  rows: TableRowSpec[];
  notes: string[];
} {
  if (kind === 'whole') {
    return {
      title: WHOLE_FORM_TITLE,
      headers: WHOLE_TABLE_HEADERS,
      weights: WHOLE_COL_WEIGHTS,
      notes: [ENTERPRISE_NEW_PRODUCT_NOTE, '请按列填写整机产品名称、产品类型及核心技术指标。所属环节填写“整机”。'],
      rows: [
        {
          minHeight: 78,
          cells: [
            { text: '1', align: 'center' },
            { text: '' },
            { text: '' },
            { text: '整机', align: 'center' },
            ...emptyTechCells(),
          ],
        },
        {
          minHeight: 56,
          cells: [
            { text: '', align: 'center' },
            { text: '' },
            { text: '' },
            { text: '', align: 'center' },
            ...emptyTechCells(),
          ],
        },
      ],
    };
  }

  if (kind === 'whole-supporting') {
    const rows: TableRowSpec[] = [];
    let seq = 1;
    for (const category of WHOLE_SUBFORM_CATEGORIES) {
      for (let i = 0; i < 2; i += 1) {
        rows.push({
          minHeight: 52,
          cells: [
            { text: String(seq), align: 'center' },
            { text: '' },
            { text: '' },
            { text: i === 0 ? category : '', align: 'center' },
            ...emptyTechCells(),
          ],
        });
        seq += 1;
      }
    }
    return {
      title: WHOLE_SUPPORTING_FORM_TITLE,
      headers: WHOLE_TABLE_HEADERS,
      weights: WHOLE_COL_WEIGHTS,
      notes: [
        ENTERPRISE_NEW_PRODUCT_NOTE,
        '请填写本表所关联整机的产品名称和产品类型，并按所属环节分组填写配套零部件。',
      ],
      rows,
    };
  }

  if (kind === 'part') {
    const rows: TableRowSpec[] = [];
    let seq = 1;
    for (const category of PART_CATEGORIES) {
      for (let i = 0; i < 2; i += 1) {
        rows.push({
          minHeight: 52,
          cells: [
            { text: String(seq), align: 'center' },
            { text: '' },
            { text: i === 0 ? category : '', align: 'center' },
            ...emptyTechCells(),
          ],
        });
        seq += 1;
      }
    }
    return {
      title: PART_FORM_TITLE,
      headers: PART_TABLE_HEADERS,
      weights: PART_COL_WEIGHTS,
      notes: [
        ENTERPRISE_NEW_PRODUCT_NOTE,
        '配套整机请在表头上方基本信息区填写，不要漏填。',
      ],
      rows,
    };
  }

  const hospitalRows: TableRowSpec[] = [];
  for (let i = 1; i <= 6; i += 1) {
    hospitalRows.push({
      minHeight: 48,
      cells: HOSPITAL_TABLE_HEADERS.map((_, idx) =>
        idx === 0 ? { text: String(i), align: 'center' } : { text: '' },
      ),
    });
  }
  return {
    title: HOSPITAL_FORM_TITLE,
    headers: HOSPITAL_TABLE_HEADERS,
    weights: HOSPITAL_COL_WEIGHTS,
    notes: ['一个装备按照一行填写。选择“暂未配置”时，品牌及装机年份、存在问题按实际填写。'],
    rows: hospitalRows,
  };
}

export async function generateBlankTemplatePdf(
  kind: BlankTemplateKind,
  fontBytes: Uint8Array,
): Promise<Uint8Array> {
  const ctx = await createDoc(fontBytes);
  const spec = buildBlankRows(kind);
  const usable = A4_LANDSCAPE.width - MARGIN * 2;
  const writer = new LandscapeTableWriter(
    ctx,
    spec.title,
    spec.headers,
    colWidths(spec.weights, usable),
    blankInfoLines(kind),
    spec.notes,
  );
  for (const row of spec.rows) writer.writeRow(row);
  writer.finish();
  ctx.doc.setTitle(BLANK_TEMPLATES[kind].filename.replace(/\.pdf$/i, ''));
  return ctx.doc.save();
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function respondentLabel(type: MedicalSubmissionAnswers['enterpriseType']): string {
  if (type === 'whole') return '整机企业';
  if (type === 'part') return '零部件企业';
  return '医疗机构';
}

function organizationOf(answers: MedicalSubmissionAnswers): string {
  return answers.enterpriseType === 'hospital' ? answers.hospitalName : answers.enterprise;
}

async function drawReceiptHomepage(ctx: DrawContext, input: FilledPdfInput): Promise<void> {
  const usable = A4_PORTRAIT.width - MARGIN * 2;
  const title = '高端医疗装备征集与需求调研提交回执';
  const contHeader = `${title}（续）`;

  const cursor: FlowCursor = {
    page: ctx.doc.addPage([A4_PORTRAIT.width, A4_PORTRAIT.height]),
    y: A4_PORTRAIT.height - MARGIN - 8,
    openNextPage: () => {
      const nextPage = ctx.doc.addPage([A4_PORTRAIT.width, A4_PORTRAIT.height]);
      let nextY = A4_PORTRAIT.height - MARGIN - 8;
      const contLines = layoutScriptText(contHeader, undefined, ctx.font, 10, usable);
      drawWrapped(nextPage, ctx.font, contLines, MARGIN, nextY, 10, MUTED, 2);
      nextY -= blockHeight(contLines.length, 10, 2) + 6;
      return { page: nextPage, y: nextY };
    },
  };

  const titleLines = layoutScriptText(title, undefined, ctx.font, 16, usable);
  writeFlowLines(cursor, ctx.font, titleLines, 16, 4, 10, NAVY);

  const answers = input.answers;
  const rows: InfoLine[] = [
    { label: '回执号', value: input.receipt },
    { label: '提交编号', value: String(input.seq) },
    { label: '提交时间（北京时间）', value: formatBeijingTimestamp(input.submittedAt) },
    { label: '填报主体', value: respondentLabel(answers.enterpriseType) },
    { label: '填报单位', value: organizationOf(answers) },
  ];

  if (answers.enterpriseType === 'hospital') {
    rows.push(
      { label: '临床科室', value: answers.department },
      { label: '专家姓名', value: answers.expertName },
      { label: '职务职称', value: answers.title },
      { label: '联系电话', value: answers.phone },
    );
  } else {
    rows.push(
      { label: '填报人', value: answers.contactName },
      { label: '联系电话', value: answers.phone },
      {
        label: '产品名称',
        value: answers.productName,
        scripts: rangesOf(answers.scripts, 'productName'),
      },
    );
    if (answers.enterpriseType === 'part') {
      rows.push({
        label: '配套整机',
        value: answers.supportingMachine,
        scripts: rangesOf(answers.scripts, 'supportingMachine'),
      });
    }
  }

  if (input.attachment) {
    rows.push({
      label: '证明材料压缩包',
      value: `${input.attachment.originalName}（${formatBytes(input.attachment.sizeBytes)}）`,
    });
  }

  for (const row of rows) {
    const laid = layoutLabeledLine(row, ctx.font, 11, usable);
    writeFlowLines(cursor, ctx.font, laid, 11, 3, 4, INK);
  }

  cursor.y -= 12;
  const hint = layoutScriptText(
    '本页为提交回执。后续页面为按原表结构排出的完整已填表单。请填报人自行留存本文件。',
    undefined,
    ctx.font,
    10,
    usable,
  );
  writeFlowLines(cursor, ctx.font, hint, 10, 3, 0, MUTED);
}

function filledInfoLines(
  answers: MedicalSubmissionAnswers,
  attachment?: PdfAttachmentInfo | null,
): InfoLine[] {
  const lines: InfoLine[] = [];
  if (answers.enterpriseType === 'hospital') {
    lines.push(
      { label: '所在单位', value: answers.hospitalName },
      { label: '临床科室', value: answers.department },
      { label: '专家姓名', value: answers.expertName },
      { label: '职务职称', value: answers.title },
      { label: '联系电话', value: answers.phone },
    );
  } else {
    lines.push(
      { label: '企业名称', value: answers.enterprise },
      { label: '填报人', value: answers.contactName },
      { label: '联系电话', value: answers.phone },
    );
    if (answers.enterpriseType === 'part') {
      lines.push({
        label: '配套整机',
        value: answers.supportingMachine,
        scripts: rangesOf(answers.scripts, 'supportingMachine'),
      });
    }
  }
  if (attachment) {
    lines.push({
      label: '证明材料压缩包',
      value: `${attachment.originalName}（${formatBytes(attachment.sizeBytes)}）`,
    });
  }
  return lines;
}

function writeFilledForm(ctx: DrawContext, input: FilledPdfInput): void {
  const answers = input.answers;
  const usable = A4_LANDSCAPE.width - MARGIN * 2;

  if (answers.enterpriseType === 'whole') {
    const writer = new LandscapeTableWriter(
      ctx,
      '高端医疗装备新产品征集表',
      WHOLE_TABLE_HEADERS,
      colWidths(WHOLE_COL_WEIGHTS, usable),
      filledInfoLines(answers, input.attachment),
      [ENTERPRISE_NEW_PRODUCT_NOTE],
    );
    writer.writeRow({
      cells: [
        { text: '1', align: 'center' },
        { text: answers.productName, scripts: rangesOf(answers.scripts, 'productName') },
        { text: answers.productType },
        { text: '整机', align: 'center' },
        ...techCells(answers.whole, answers.scripts, 'whole'),
      ],
    });
    answers.subforms.forEach((sub, idx) => {
      writer.writeRow({
        cells: [
          { text: String(idx + 2), align: 'center' },
          { text: answers.productName, scripts: rangesOf(answers.scripts, 'productName') },
          { text: answers.productType },
          { text: sub.category, align: 'center' },
          ...techCells(sub, answers.scripts, `subforms.${idx}`),
        ],
      });
    });
    writer.finish();
    return;
  }

  if (answers.enterpriseType === 'part') {
    const writer = new LandscapeTableWriter(
      ctx,
      '高端医疗装备零部件产品征集表',
      PART_TABLE_HEADERS,
      colWidths(PART_COL_WEIGHTS, usable),
      filledInfoLines(answers, input.attachment),
      [ENTERPRISE_NEW_PRODUCT_NOTE],
    );
    writer.writeRow({
      cells: [
        { text: '1', align: 'center' },
        { text: answers.productName, scripts: rangesOf(answers.scripts, 'productName') },
        { text: answers.category, align: 'center' },
        ...techCells(answers.part, answers.scripts, 'part'),
      ],
    });
    writer.finish();
    return;
  }

  const writer = new LandscapeTableWriter(
    ctx,
    HOSPITAL_FORM_TITLE,
    HOSPITAL_TABLE_HEADERS,
    colWidths(HOSPITAL_COL_WEIGHTS, usable),
    filledInfoLines(answers, null),
    [],
  );
  answers.demands.forEach((item, idx) => {
    writer.writeRow({
      cells: [
        { text: String(idx + 1), align: 'center' },
        { text: answers.hospitalName },
        { text: answers.department },
        { text: answers.expertName },
        { text: answers.title },
        { text: answers.phone },
        {
          text: item.equipmentName,
          scripts: rangesOf(answers.scripts, `demands.${idx}.equipmentName`),
        },
        {
          text: item.targetDisease,
          scripts: rangesOf(answers.scripts, `demands.${idx}.targetDisease`),
        },
        { text: item.currentOrigin },
        {
          text: item.brandAndYear,
          scripts: rangesOf(answers.scripts, `demands.${idx}.brandAndYear`),
        },
        {
          text: item.existingProblems,
          scripts: rangesOf(answers.scripts, `demands.${idx}.existingProblems`),
        },
        {
          text: item.futureRequirements,
          scripts: rangesOf(answers.scripts, `demands.${idx}.futureRequirements`),
        },
        { text: item.willingToTrial },
      ],
    });
  });
  writer.finish();
}

export async function generateFilledSubmissionPdf(input: FilledPdfInput): Promise<Uint8Array> {
  const ctx = await createDoc(input.fontBytes);
  ctx.doc.setTitle(`回执及填报表-${input.receipt}`);
  await drawReceiptHomepage(ctx, input);
  writeFilledForm(ctx, input);
  return ctx.doc.save();
}

export function filledPdfFilename(receipt: string): string {
  return `回执及填报表-${receipt}.pdf`;
}
