import type { PDFFont } from 'pdf-lib';
import type { ScriptRange } from '../schema-types';
import { textRuns } from '../scripts';

export interface LaidOutRun {
  text: string;
  script?: 'sup' | 'sub';
  width: number;
  size: number;
}

export type LaidOutLine = LaidOutRun[];

const SCRIPT_SCALE = 0.62;

export function scriptFontSize(baseSize: number, script?: 'sup' | 'sub'): number {
  return script ? baseSize * SCRIPT_SCALE : baseSize;
}

export function scriptBaselineShift(baseSize: number, script?: 'sup' | 'sub'): number {
  if (script === 'sup') return baseSize * 0.38;
  if (script === 'sub') return -baseSize * 0.16;
  return 0;
}

function measureText(font: PDFFont, text: string, size: number): number {
  if (!text) return 0;
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    return Array.from(text).length * size;
  }
}

/**
 * Lay out original text with UTF-16 script ranges.
 * Format runs come from the original string first; widths are measured afterwards.
 */
export function layoutScriptText(
  text: string,
  ranges: ScriptRange[] | undefined,
  font: PDFFont,
  baseSize: number,
  maxWidth: number,
): LaidOutLine[] {
  const source = text ?? '';
  const runs = textRuns(source, ranges);
  const lines: LaidOutLine[] = [];
  let current: LaidOutLine = [];
  let currentWidth = 0;

  const pushLine = () => {
    lines.push(current);
    current = [];
    currentWidth = 0;
  };

  const appendChar = (ch: string, script: 'sup' | 'sub' | undefined) => {
    const size = scriptFontSize(baseSize, script);
    const width = measureText(font, ch, size);
    const last = current[current.length - 1];
    if (last && last.script === script && last.size === size) {
      last.text += ch;
      last.width += width;
    } else {
      current.push({ text: ch, script, width, size });
    }
    currentWidth += width;
  };

  for (const run of runs) {
    let i = 0;
    while (i < run.text.length) {
      const code = run.text.codePointAt(i)!;
      const ch = String.fromCodePoint(code);
      if (ch === '\n') {
        pushLine();
        i += ch.length;
        continue;
      }
      if (ch === '\r') {
        i += 1;
        continue;
      }
      const size = scriptFontSize(baseSize, run.script);
      const width = measureText(font, ch, size);
      if (currentWidth > 0 && currentWidth + width > maxWidth) {
        pushLine();
      }
      appendChar(ch, run.script);
      i += ch.length;
    }
  }

  if (current.length > 0 || lines.length === 0) {
    lines.push(current);
  }
  return lines;
}

export function lineAdvance(baseSize: number): number {
  return baseSize * 1.38;
}

export function blockHeight(lineCount: number, baseSize: number, paddingY: number): number {
  return paddingY * 2 + Math.max(1, lineCount) * lineAdvance(baseSize);
}
