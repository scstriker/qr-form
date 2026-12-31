// A tab opened before deployment must still be able to download its receipt.
// Import the shipped files without a DOM: importing the SPA here would remount it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

const dist = new URL('../dist/', import.meta.url);
const load = name => import(new URL('assets/' + name, dist));
const { generateFilledSubmissionPdf, filledPdfFilename } = await load('generate-DH7TmhCN.js');
const { loadPdfFontBytes } = await load('pdf-assets-BtrOueGL.js');
for (const name of ['generate-BI_EL23w.js', 'receipt-generator-v1.js']) {
  const mod = await load(name);
  assert.equal(mod.generateFilledSubmissionPdf, generateFilledSubmissionPdf);
  assert.equal(mod.filledPdfFilename, filledPdfFilename);
}
assert.equal((await load('receipt-font-v1.js')).loadPdfFontBytes, loadPdfFontBytes);

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async url => {
    assert.match(url, /^\/assets\/[\w.-]+\.ttf$/);
    return new Response(await readFile(new URL(url.slice(1), dist)));
  };
  const receipt = 'F261231-EXAMPLE001';
  const bytes = await generateFilledSubmissionPdf({
    receipt, seq: 1, submittedAt: 1798718400, attachment: null,
    fontBytes: await loadPdfFontBytes(),
    answers: {
      templateVersion: 'medical-equip-v1', enterpriseType: 'part',
      enterprise: '测试单位', contactName: '测试', phone: '13000000000',
      productName: '球管', category: '关键零部件', supportingMachine: 'CT',
      part: {
        techItem: '热容量', indicator: 'MHU', intl: '7', domestic: '6',
        goal2030: '8', goal2035: '9', evidence: '示例',
      },
    },
  });
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 2);
  assert.ok(pdf.getTitle()?.includes(receipt));
  assert.ok(filledPdfFilename(receipt).includes(receipt));
  console.log('Receipt download verified for the current and previous entry points.');
} finally {
  globalThis.fetch = originalFetch;
}
