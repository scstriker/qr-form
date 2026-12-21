import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLANK_TEMPLATES, type BlankTemplateKind } from '../shared/pdf/catalog';
import { generateBlankTemplatePdf } from '../shared/pdf/generate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontBytes = new Uint8Array(
  readFileSync(path.join(root, 'src/assets/fonts/NotoSansSC-Regular.ttf')),
);
const outDir = path.join(root, 'public/templates');
mkdirSync(outDir, { recursive: true });

const kinds = Object.keys(BLANK_TEMPLATES) as BlankTemplateKind[];
for (const kind of kinds) {
  const bytes = await generateBlankTemplatePdf(kind, fontBytes);
  const dest = path.join(outDir, BLANK_TEMPLATES[kind].filename);
  writeFileSync(dest, bytes);
  console.log(`wrote ${dest} (${bytes.byteLength} bytes)`);
}
