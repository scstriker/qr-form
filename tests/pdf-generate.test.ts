import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { describe, expect, it } from 'vitest';
import { MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import type {
  HospitalSubmissionAnswers,
  PartSubmissionAnswers,
  WholeSubmissionAnswers,
} from '../shared/schema-types';
import {
  HOSPITAL_TABLE_HEADERS,
  PART_TABLE_HEADERS,
  WHOLE_TABLE_HEADERS,
  blankTemplatesForSide,
} from '../shared/pdf/catalog';
import {
  filledPdfFilename,
  generateBlankTemplatePdf,
  generateFilledSubmissionPdf,
} from '../shared/pdf/generate';

const ROOT = path.resolve(__dirname, '..');
const FONT = new Uint8Array(
  readFileSync(path.join(ROOT, 'src/assets/fonts/NotoSansSC-Regular.ttf')),
);
const SAMPLE_DIR = path.join(ROOT, 'artifacts/pdf-samples');

function decodePageContentStreams(doc: PDFDocument): string[] {
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const refs = Array.isArray((contents as unknown as { array?: unknown[] })?.array)
      ? ((contents as unknown as { array: unknown[] }).array)
      : contents
        ? [contents]
        : [];
    const chunks: string[] = [];
    for (const ref of refs) {
      const obj = doc.context.lookup(ref as never);
      if (obj instanceof PDFRawStream) {
        const filter = obj.dict.get(PDFName.of('Filter'));
        const raw = Buffer.from(obj.contents);
        const buf =
          filter && String(filter).includes('FlateDecode') ? inflateSync(raw) : raw;
        chunks.push(buf.toString('latin1'));
      }
    }
    return chunks.join('\n');
  });
}

async function encodePdfHexRun(text: string): Promise<string> {
  const probe = await PDFDocument.create();
  probe.registerFontkit(fontkit);
  const font = await probe.embedFont(FONT, { subset: false, features: { locl: false } });
  return String(font.encodeText(text));
}

function wholeAnswers(): WholeSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise: '示例整机医疗装备有限公司',
    contactName: '王工',
    phone: '13800138000',
    productName: '双C形臂血管造影X射线机',
    productType: '短板产品',
    whole: {
      techItem: '双C形臂血管造影X射线机',
      indicator: 'P额定\n灵敏度10−6',
      intl: '德国示例企业已备案型号：空间分辨率≥5lp/mm',
      domestic: '国内暂无对标整机产品',
      goal2030: 'P额定达到阶段目标',
      goal2035: '灵敏度优于10−6',
      evidence: '公开备案链接 https://example.test/device/very-long-path-segment',
    },
    subforms: [
      {
        category: '关键零部件',
        techItem: 'DSA数字平板探测器',
        indicator: '像素尺寸',
        intl: '美国示例型号 ≤194μm',
        domestic: '国内样机 ≤150μm',
        goal2030: '像素尺寸目标',
        goal2035: '像素尺寸目标',
        evidence: '',
      },
    ],
    scripts: {
      'whole.indicator': [
        [1, 3, 'sub'],
        [9, 11, 'sup'],
      ],
    },
  };
}

function partAnswers(): PartSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'part',
    enterprise: '示例零部件有限公司',
    contactName: '李工',
    phone: '13900139000',
    productName: 'DSA数字平板探测器',
    category: '关键零部件',
    supportingMachine: '双C形臂血管造影X射线机（DSA）',
    part: {
      techItem: 'DSA数字平板探测器',
      indicator: '有效采集面积',
      intl: '美国示例产品',
      domestic: '国内示例产品',
      goal2030: '阶段目标',
      goal2035: '最终目标',
      evidence: '注册证号示例',
    },
  };
}

function hospitalAnswers(): HospitalSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'hospital',
    hospitalName: '示例大学附属医院',
    department: '放射科',
    expertName: '赵医师',
    title: '主任医师',
    phone: '13700137000',
    demands: [
      {
        equipmentName: '双C形臂血管造影X射线机',
        targetDisease: '急性缺血性脑卒中取栓',
        currentOrigin: '暂未配置',
        brandAndYear: '',
        existingProblems: '本院暂未配置，基层转诊时间长',
        futureRequirements: '低剂量高帧率采集，空间分辨率优于P额定对应指标',
        willingToTrial: '愿意',
      },
    ],
    scripts: {
      'demands.0.futureRequirements': [[17, 19, 'sub']],
    },
  };
}

describe('PDF blank templates and filled submission rendering', () => {
  it('maps 2/1/1 blank downloads and original-table headers', () => {
    expect(blankTemplatesForSide('whole').map((item) => item.filename)).toEqual([
      '整机产品征集表.pdf',
      '配套零部件征集表.pdf',
    ]);
    expect(blankTemplatesForSide('part').map((item) => item.filename)).toEqual([
      '零部件产品征集表.pdf',
    ]);
    expect(blankTemplatesForSide('hospital').map((item) => item.filename)).toEqual([
      '高端医疗装备需求调研表.pdf',
    ]);
    expect(WHOLE_TABLE_HEADERS).toHaveLength(11);
    expect(PART_TABLE_HEADERS).toHaveLength(10);
    expect(HOSPITAL_TABLE_HEADERS).toHaveLength(13);
    expect(filledPdfFilename('F261221-TEST')).toBe('回执及填报表-F261221-TEST.pdf');
  });

  it('generates four blank templates and three filled PDFs with Chinese text', async () => {
    mkdirSync(SAMPLE_DIR, { recursive: true });
    mkdirSync(path.join(ROOT, 'public/templates'), { recursive: true });

    const blanks = [
      ['whole', '整机产品征集表.pdf'],
      ['whole-supporting', '配套零部件征集表.pdf'],
      ['part', '零部件产品征集表.pdf'],
      ['hospital', '高端医疗装备需求调研表.pdf'],
    ] as const;

    for (const [kind, filename] of blanks) {
      const bytes = await generateBlankTemplatePdf(kind, FONT);
      expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(bytes.byteLength).toBeGreaterThan(1000);
      writeFileSync(path.join(SAMPLE_DIR, filename), bytes);
      writeFileSync(path.join(ROOT, 'public/templates', filename), bytes);
    }

    const filled = [
      [
        '回执及填报表-F261221-WHOLE.pdf',
        {
          receipt: 'F261221-WHOLE',
          seq: 201,
          submittedAt: 1_797_800_000,
          answers: wholeAnswers(),
          attachment: { originalName: '整机证明材料.zip', sizeBytes: 2048 },
          fontBytes: FONT,
        },
      ],
      [
        '回执及填报表-F261221-PART.pdf',
        {
          receipt: 'F261221-PART',
          seq: 202,
          submittedAt: 1_797_800_100,
          answers: partAnswers(),
          attachment: null,
          fontBytes: FONT,
        },
      ],
      [
        '回执及填报表-F261221-HOSP.pdf',
        {
          receipt: 'F261221-HOSP',
          seq: 203,
          submittedAt: 1_797_800_200,
          answers: hospitalAnswers(),
          attachment: null,
          fontBytes: FONT,
        },
      ],
    ] as const;

    for (const [filename, input] of filled) {
      const bytes = await generateFilledSubmissionPdf(input);
      expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(bytes.byteLength).toBeGreaterThan(2000);
      writeFileSync(path.join(SAMPLE_DIR, filename), bytes);
    }
  }, 60_000);

  it('paginates 60-line supportingMachine across portrait receipt and landscape info without truncation or margin overflow, and preserves scripts on productName & supportingMachine', async () => {
    const models60 = Array.from({ length: 60 }, (_, idx) =>
      `M${String(idx + 1).padStart(2, '0')}`,
    );
    // Replace M01 and M60 with script-annotated strings while keeping 60 lines <= 300 chars
    models60[0] = 'M01-10−6';
    models60[59] = 'M60-Gd2O2S';
    const supportingMachine = models60.join('\n');
    expect(supportingMachine.length).toBeLessThanOrEqual(300);

    const m60Offset = supportingMachine.lastIndexOf('M60-Gd2O2S');
    const answers: PartSubmissionAnswers = {
      ...partAnswers(),
      productName: 'Gd2O2S闪烁体探测器',
      supportingMachine,
      scripts: {
        productName: [
          [2, 3, 'sub'],
          [4, 5, 'sub'],
        ],
        supportingMachine: [
          [6, 8, 'sup'], // "−6" in "M01-10−6"
          [m60Offset + 6, m60Offset + 7, 'sub'], // first "2" in "M60-Gd2O2S"
          [m60Offset + 8, m60Offset + 9, 'sub'], // second "2" in "M60-Gd2O2S"
        ],
      },
    };

    const bytes = await generateFilledSubmissionPdf({
      receipt: 'F261221-PART60',
      seq: 301,
      submittedAt: 1_797_800_300,
      answers,
      attachment: { originalName: '六十型号配套证明.zip', sizeBytes: 12_345 },
      fontBytes: FONT,
    });
    mkdirSync(SAMPLE_DIR, { recursive: true });
    writeFileSync(path.join(SAMPLE_DIR, '回执及填报表-F261221-PART60.pdf'), bytes);

    const doc = await PDFDocument.load(bytes);
    const pages = doc.getPages();
    // 60 lines requires 2 portrait receipt pages + 2 landscape table pages = 4 pages total
    expect(pages.length).toBe(4);

    const portraitPages = pages.filter((p) => p.getSize().height > p.getSize().width);
    const landscapePages = pages.filter((p) => p.getSize().width > p.getSize().height);
    expect(portraitPages.length).toBe(2);
    expect(landscapePages.length).toBe(2);

    const streams = decodePageContentStreams(doc);
    const portraitStream = streams.slice(0, portraitPages.length).join('\n');
    const landscapeStream = streams.slice(portraitPages.length).join('\n');

    // Verify full runs for first model, middle model, final model M60, attachment row, and superscript run
    const [firstRunHex, m36Hex, m60RunHex, zipRowHex, supMinus6Hex, prodPrefixHex] =
      await Promise.all([
        encodePdfHexRun('配套整机：M01-10'),
        encodePdfHexRun('M36'),
        encodePdfHexRun('M60-Gd'),
        encodePdfHexRun('证明材料压缩包：六十型号配套证明.zip（12.3 KB）'),
        encodePdfHexRun('−6'),
        encodePdfHexRun('产品名称：Gd'),
      ]);

    expect(portraitStream).toContain(prodPrefixHex);
    expect(portraitStream).toContain(firstRunHex);
    expect(portraitStream).toContain(m36Hex);
    expect(portraitStream).toContain(m60RunHex);
    expect(portraitStream).toContain(zipRowHex);
    expect(portraitStream).toContain(supMinus6Hex);

    expect(landscapeStream).toContain(firstRunHex);
    expect(landscapeStream).toContain(m36Hex);
    expect(landscapeStream).toContain(m60RunHex);
    expect(landscapeStream).toContain(zipRowHex);
    expect(landscapeStream).toContain(supMinus6Hex);

    // Verify scaled superscript/subscript font sizes appear on BOTH receipt (11 * 0.62 = 6.82)
    // and landscape info block (9 * 0.62 = 5.58)
    expect(portraitStream).toMatch(/\b6\.82\s+Tf\b/);
    expect(landscapeStream).toMatch(/\b5\.58\s+Tf\b/);

    // Verify no text matrix (Tm) or rectangle (re) drops below bottom margin tolerance
    for (const stream of streams) {
      for (const match of stream.matchAll(
        /1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/g,
      )) {
        const y = Number(match[2]);
        expect(y).toBeGreaterThanOrEqual(18);
      }
      for (const match of stream.matchAll(
        /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re/g,
      )) {
        const rectBottom = Number(match[2]);
        expect(rectBottom).toBeGreaterThanOrEqual(21.5);
      }
    }
  }, 60_000);

  it('keeps the four blank templates on the baseline page counts 1/2/2/1', async () => {
    const expected = [
      ['整机产品征集表.pdf', 1],
      ['配套零部件征集表.pdf', 2],
      ['零部件产品征集表.pdf', 2],
      ['高端医疗装备需求调研表.pdf', 1],
    ] as const;
    for (const [filename, pages] of expected) {
      const bytes = new Uint8Array(readFileSync(path.join(ROOT, 'public/templates', filename)));
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount(), filename).toBe(pages);
    }
  });

  it('sweeps supportingMachine line counts 1..80 and inspects every PDF binary stream for margins, glyphs, completeness, and orphan headers', async () => {
    const hexBody = (encoded: string) => encoded.replace(/[<>]/g, '');
    const firstHex = hexBody(await encodePdfHexRun('L01'));
    const zipHex = hexBody(await encodePdfHexRun('八十行扫描证明.zip'));
    const retainHex = hexBody(await encodePdfHexRun('请填报人自行留存本文件'));

    for (let lineCount = 1; lineCount <= 80; lineCount += 1) {
      const lines = Array.from({ length: lineCount }, (_, idx) =>
        `L${String(idx + 1).padStart(2, '0')}`,
      );
      const supportingMachine = lines.join('\n');
      const lastHex = hexBody(await encodePdfHexRun(lines[lineCount - 1]!));
      const answers: PartSubmissionAnswers = {
        ...partAnswers(),
        productName: '扫描探测器',
        supportingMachine,
      };
      const bytes = await generateFilledSubmissionPdf({
        receipt: `F261221-SWEEP${String(lineCount).padStart(2, '0')}`,
        seq: 400 + lineCount,
        submittedAt: 1_797_800_400,
        answers,
        attachment: { originalName: '八十行扫描证明.zip', sizeBytes: 2048 },
        fontBytes: FONT,
      });

      const doc = await PDFDocument.load(bytes);
      const pages = doc.getPages();
      const streams = decodePageContentStreams(doc);
      const portraitCount = pages.filter((p) => p.getSize().height > p.getSize().width).length;
      const all = streams.join('\n');

      expect(all.includes('7367'), `lineCount=${lineCount} glyph 7367`).toBe(false);
      expect(all.includes('7368'), `lineCount=${lineCount} glyph 7368`).toBe(false);
      expect(all.includes('7369'), `lineCount=${lineCount} glyph 7369`).toBe(false);
      expect(all.includes('7370'), `lineCount=${lineCount} glyph 7370`).toBe(false);
      expect(all).toContain(firstHex);
      expect(all).toContain(lastHex);
      expect(all).toContain(zipHex);
      expect(all).toContain(retainHex);

      pages.forEach((page, pageIdx) => {
        const stream = streams[pageIdx] ?? '';
        const { width } = page.getSize();
        for (const match of stream.matchAll(
          /1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/g,
        )) {
          const x = Number(match[1]);
          const y = Number(match[2]);
          expect(y, `lineCount=${lineCount} page=${pageIdx + 1} Tm y`).toBeGreaterThanOrEqual(18);
          expect(x, `lineCount=${lineCount} page=${pageIdx + 1} Tm x`).toBeGreaterThanOrEqual(21.5);
          expect(x, `lineCount=${lineCount} page=${pageIdx + 1} Tm x max`).toBeLessThanOrEqual(
            width - 21.5,
          );
        }
        for (const match of stream.matchAll(
          /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re/g,
        )) {
          const rectBottom = Number(match[2]);
          expect(
            rectBottom,
            `lineCount=${lineCount} page=${pageIdx + 1} re bottom`,
          ).toBeGreaterThanOrEqual(21.5);
        }
        for (const match of stream.matchAll(
          /1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+cm[\s\S]{0,120}?0\s+0\s+m/g,
        )) {
          expect(
            Number(match[2]),
            `lineCount=${lineCount} page=${pageIdx + 1} path-rect bottom`,
          ).toBeGreaterThanOrEqual(21.5);
        }

        if (
          page.getSize().width > page.getSize().height &&
          stream.includes('0.91 0.93 0.96 rg')
        ) {
          expect(
            /\b8\s+Tf\b/.test(stream),
            `lineCount=${lineCount} page=${pageIdx + 1} orphan header`,
          ).toBe(true);
        }
      });

      expect(portraitCount).toBeGreaterThanOrEqual(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }, 300_000);

  it('B1 generates 150-line and 300-wide-char supportingMachine PDFs without overflow or runaway pagination', async () => {
    const cases = [
      { name: '150-lines', supportingMachine: '1\n'.repeat(150).trim() },
      { name: '300-W', supportingMachine: 'W'.repeat(300) },
    ] as const;

    for (const sample of cases) {
      const started = Date.now();
      const bytes = await generateFilledSubmissionPdf({
        receipt: `F261221-${sample.name}`,
        seq: 501,
        submittedAt: 1_797_800_500,
        answers: {
          ...partAnswers(),
          supportingMachine: sample.supportingMachine,
        },
        attachment: null,
        fontBytes: FONT,
      });
      expect(Date.now() - started).toBeLessThan(20_000);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBeGreaterThan(1);
      expect(doc.getPageCount()).toBeLessThan(40);
      const streams = decodePageContentStreams(doc);
      const all = streams.join('\n');
      expect(all.includes('7367') || all.includes('7368') || all.includes('7369') || all.includes('7370')).toBe(
        false,
      );
      doc.getPages().forEach((page, pageIdx) => {
        const stream = streams[pageIdx] ?? '';
        const { width } = page.getSize();
        for (const match of stream.matchAll(
          /1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/g,
        )) {
          expect(Number(match[2])).toBeGreaterThanOrEqual(18);
          expect(Number(match[1])).toBeGreaterThanOrEqual(21.5);
          expect(Number(match[1])).toBeLessThanOrEqual(width - 21.5);
        }
        for (const match of stream.matchAll(
          /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re/g,
        )) {
          expect(Number(match[2])).toBeGreaterThanOrEqual(21.5);
        }
        for (const match of stream.matchAll(
          /1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+cm[\s\S]{0,120}?0\s+0\s+m/g,
        )) {
          expect(Number(match[2])).toBeGreaterThanOrEqual(21.5);
        }
      });
    }
  }, 60_000);

  it('B2 keeps shifted productName/supportingMachine scripts off the fullwidth colon and preserves surrogate-adjacent marks', async () => {
    const productName = 'A𠀀Z';
    const supportingMachine = 'B𠀀Y';
    const answers: PartSubmissionAnswers = {
      ...partAnswers(),
      productName,
      supportingMachine,
      scripts: {
        productName: [
          [0, 1, 'sup'],
          [1, 3, 'sub'],
          [3, 4, 'sub'],
        ],
        supportingMachine: [
          [0, 1, 'sup'],
          [1, 3, 'sub'],
          [3, 4, 'sub'],
        ],
      },
    };
    const bytes = await generateFilledSubmissionPdf({
      receipt: 'F261221-B2',
      seq: 502,
      submittedAt: 1_797_800_502,
      answers,
      attachment: null,
      fontBytes: FONT,
    });
    const doc = await PDFDocument.load(bytes);
    const streams = decodePageContentStreams(doc);
    const portrait = streams
      .filter((_, idx) => doc.getPages()[idx]!.getSize().height > doc.getPages()[idx]!.getSize().width)
      .join('\n');
    const landscape = streams
      .filter((_, idx) => doc.getPages()[idx]!.getSize().width > doc.getPages()[idx]!.getSize().height)
      .join('\n');

    const hexBody = (encoded: string) => encoded.replace(/[<>]/g, '');
    const productPrefix = hexBody(await encodePdfHexRun('产品名称：'));
    const machinePrefix = hexBody(await encodePdfHexRun('配套整机：'));
    const productFirst = hexBody(await encodePdfHexRun('A'));
    const machineFirst = hexBody(await encodePdfHexRun('B'));
    expect(portrait).toContain(productPrefix);
    expect(portrait).toContain(machinePrefix);
    expect(portrait).toContain(productFirst);
    expect(portrait).toContain(machineFirst);
    expect(portrait).toMatch(/\b6\.82\s+Tf\b/);
    expect(landscape).toContain(machinePrefix);
    expect(landscape).toMatch(/\b5\.58\s+Tf\b/);
    expect(portrait.includes('7367') || landscape.includes('7367')).toBe(false);
  }, 60_000);

  it('draws Unicode super/subscripts with real glyphs instead of missing-glyph 0000', async () => {
    const hexBody = (encoded: string) => encoded.replace(/[<>]/g, '');
    const glyphIds = (stream: string) =>
      [...stream.matchAll(/<([0-9A-Fa-f]+)>/g)].flatMap((match) => {
        const body = match[1] ?? '';
        const ids: string[] = [];
        for (let i = 0; i + 4 <= body.length; i += 4) ids.push(body.slice(i, i + 4).toUpperCase());
        return ids;
      });

    expect(hexBody(await encodePdfHexRun('₂'))).toBe('0000');
    expect(hexBody(await encodePdfHexRun('⁻'))).toBe('0000');
    expect(hexBody(await encodePdfHexRun('⁶'))).toBe('0000');
    expect(hexBody(await encodePdfHexRun('³'))).not.toBe('0000');
    expect(hexBody(await encodePdfHexRun('²'))).not.toBe('0000');

    const answers: PartSubmissionAnswers = {
      ...partAnswers(),
      productName: 'CO₂传感器',
      supportingMachine: 'H₂O 10⁻⁶ mm³ X²',
    };
    const bytes = await generateFilledSubmissionPdf({
      receipt: 'F261221-UNICODE-SCRIPTS',
      seq: 601,
      submittedAt: 1_797_800_601,
      answers,
      attachment: null,
      fontBytes: FONT,
    });
    const doc = await PDFDocument.load(bytes);
    const streams = decodePageContentStreams(doc);
    const portrait = streams
      .filter((_, idx) => doc.getPages()[idx]!.getSize().height > doc.getPages()[idx]!.getSize().width)
      .join('\n');
    const landscape = streams
      .filter((_, idx) => doc.getPages()[idx]!.getSize().width > doc.getPages()[idx]!.getSize().height)
      .join('\n');
    const all = streams.join('\n');

    expect(glyphIds(all)).not.toContain('0000');
    expect(portrait).toContain(hexBody(await encodePdfHexRun('CO')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('2')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('传感器')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('H')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('O')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('10')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('−')));
    expect(portrait).toContain(hexBody(await encodePdfHexRun('6')));
    expect(landscape).toContain(hexBody(await encodePdfHexRun('CO')));
    expect(landscape).toContain(hexBody(await encodePdfHexRun('H')));
    expect(landscape).toContain(hexBody(await encodePdfHexRun('10')));
    expect(portrait).toMatch(/\b6\.82\s+Tf\b/);
    expect(landscape).toMatch(/\b5\.58\s+Tf\b/);

    const formatted = await generateFilledSubmissionPdf({
      receipt: 'F261221-FORMATTED-SCRIPTS',
      seq: 602,
      submittedAt: 1_797_800_602,
      answers: {
        ...partAnswers(),
        productName: 'CO2',
        supportingMachine: '10−6',
        scripts: {
          productName: [[2, 3, 'sub']],
          supportingMachine: [[2, 4, 'sup']],
        },
      },
      attachment: null,
      fontBytes: FONT,
    });
    const formattedDoc = await PDFDocument.load(formatted);
    const formattedStreams = decodePageContentStreams(formattedDoc);
    const formattedPortrait = formattedStreams
      .filter((_, idx) => formattedDoc.getPages()[idx]!.getSize().height > formattedDoc.getPages()[idx]!.getSize().width)
      .join('\n');
    const formattedLandscape = formattedStreams
      .filter((_, idx) => formattedDoc.getPages()[idx]!.getSize().width > formattedDoc.getPages()[idx]!.getSize().height)
      .join('\n');
    expect(glyphIds(formattedStreams.join('\n'))).not.toContain('0000');
    expect(formattedPortrait).toMatch(/\b6\.82\s+Tf\b/);
    expect(formattedLandscape).toMatch(/\b5\.58\s+Tf\b/);
    expect(formattedPortrait).toContain(hexBody(await encodePdfHexRun('2')));
    expect(formattedPortrait).toContain(hexBody(await encodePdfHexRun('−6')));
  }, 60_000);
});
