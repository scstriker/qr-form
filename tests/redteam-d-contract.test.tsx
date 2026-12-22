// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import * as ExcelJSNamespace from 'exceljs';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminSubmissionRow, PartSubmissionAnswers } from '../shared/schema-types';
import { FORM_TEMPLATE, MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import { AnswerDrawer } from '../src/admin/AnswerDrawer';
import { generateMedicalSideXlsxBytes } from '../src/admin/exporters';
import { generateFilledSubmissionPdf } from '../shared/pdf/generate';
import { createApp } from '../worker/src/index';
import { createTestHarness, type TestHarnessContext } from './helpers/mock-cf-env';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

const ROOT = path.resolve(__dirname, '..');
const FONT = new Uint8Array(
  readFileSync(path.join(ROOT, 'src/assets/fonts/NotoSansSC-Regular.ttf')),
);

function decodeStreams(doc: PDFDocument): string {
  return doc
    .getPages()
    .map((page) => {
      const contents = page.node.Contents();
      const refs = Array.isArray((contents as unknown as { array?: unknown[] })?.array)
        ? (contents as unknown as { array: unknown[] }).array
        : contents
          ? [contents]
          : [];
      return refs
        .map((ref) => {
          const obj = doc.context.lookup(ref as never);
          if (!(obj instanceof PDFRawStream)) return '';
          const filter = obj.dict.get(PDFName.of('Filter'));
          const raw = Buffer.from(obj.contents);
          const buf =
            filter && String(filter).includes('FlateDecode') ? inflateSync(raw) : raw;
          return buf.toString('latin1');
        })
        .join('\n');
    })
    .join('\n');
}

describe('D frontend/backend script contract', () => {
  let harness: TestHarnessContext;
  const app = createApp();
  const slug = FORM_TEMPLATE.defaultSlug;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(() => {
    cleanup();
    harness.cleanup();
  });

  it('D persists pasted scripts through submit, receipt PDF, Excel rich text, and AnswerDrawer', async () => {
    const answers: PartSubmissionAnswers = {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part',
      enterprise: '契约测试零部件有限公司',
      contactName: '赵工',
      phone: '13900139000',
      productName: 'A B2',
      category: '关键零部件',
      supportingMachine: 'P额定=10−6',
      part: {
        techItem: '探测器',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      scripts: {
        productName: [[3, 4, 'sup']],
        supportingMachine: [
          [1, 3, 'sub'],
          [6, 8, 'sup'],
        ],
      },
    };

    const submitRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${slug}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({ answers, files: [] }),
      }),
      harness.env,
    );
    expect(submitRes.status).toBe(201);
    const receipt = (await submitRes.json()) as { receipt: string; seq: number; submittedAt: number };

    const stored = await harness.d1
      .prepare('SELECT answers_json FROM submissions WHERE receipt = ?')
      .bind(receipt.receipt)
      .first<{ answers_json: string }>();
    expect(stored?.answers_json).toBeTruthy();
    const persisted = JSON.parse(stored!.answers_json) as PartSubmissionAnswers;
    expect(persisted.scripts).toEqual(answers.scripts);

    const pdfBytes = await generateFilledSubmissionPdf({
      receipt: receipt.receipt,
      seq: receipt.seq,
      submittedAt: receipt.submittedAt,
      answers: persisted,
      attachment: null,
      fontBytes: FONT,
    });
    const pdf = await PDFDocument.load(pdfBytes);
    const stream = decodeStreams(pdf);
    const probe = await PDFDocument.create();
    probe.registerFontkit(fontkit);
    const font = await probe.embedFont(FONT, { subset: false, features: { locl: false } });
    const productPrefixHex = String(font.encodeText('产品名称：')).replace(/[<>]/g, '');
    const machinePrefixHex = String(font.encodeText('配套整机：')).replace(/[<>]/g, '');
    expect(stream).toContain(productPrefixHex);
    expect(stream).toContain(machinePrefixHex);
    expect(stream).toMatch(/\b6\.82\s+Tf\b/);

    const row: AdminSubmissionRow = {
      seq: receipt.seq,
      receipt: receipt.receipt,
      previousReceipt: null,
      answers: persisted as unknown as Record<string, unknown>,
      files: [],
      status: 'active',
      submittedAt: receipt.submittedAt,
      deletedAt: null,
    };
    const xlsx = await generateMedicalSideXlsxBytes(
      'part',
      [row],
      'https://form.sensor-cloud.org',
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      xlsx.buffer.slice(xlsx.byteOffset, xlsx.byteOffset + xlsx.byteLength) as ArrayBuffer,
    );
    const sheet = wb.getWorksheet('数据汇总')!;
    const productCell = sheet.getRow(2).getCell(7).value as {
      richText?: Array<{ text: string; font?: { vertAlign?: string } }>;
    };
    expect(productCell.richText?.some((run) => run.text === '2' && run.font?.vertAlign === 'superscript')).toBe(
      true,
    );

    render(<AnswerDrawer open row={row} onClose={() => undefined} />);
    expect(document.querySelector('sup')?.textContent).toBe('2');
    expect(document.body.textContent).toContain('P额定=10−6');
    expect(document.querySelector('sub')?.textContent).toBe('额定');
  });
});
