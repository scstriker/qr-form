import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blankTemplatesForSide } from '../shared/pdf/catalog';
import { generateBlankTemplatePdf } from '../shared/pdf/generate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontBytes = new Uint8Array(
  readFileSync(path.join(root, 'src/assets/fonts/NotoSansSC-Regular.ttf')),
);
const outDir = path.join(root, 'public/templates');
mkdirSync(outDir, { recursive: true });

const downloads = [
  ...blankTemplatesForSide('whole'),
  ...blankTemplatesForSide('part'),
  ...blankTemplatesForSide('hospital'),
];
for (const item of downloads) {
  const bytes = await generateBlankTemplatePdf(item.kind, fontBytes);
  const dest = path.join(outDir, item.filename);
  writeFileSync(dest, bytes);
  console.log(`wrote ${dest} (${bytes.byteLength} bytes)`);
}

const obsoleteSupporting = path.join(outDir, '配套零部件征集表.pdf');
if (existsSync(obsoleteSupporting)) {
  unlinkSync(obsoleteSupporting);
  console.log(`removed ${obsoleteSupporting}`);
}
