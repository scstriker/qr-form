import type { PDFFont } from 'pdf-lib';
import type { ScriptRange } from '../schema-types';
import { textRuns } from '../scripts';

const UNICODE_SUPERSCRIPT: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '−',
};
const UNICODE_SUBSCRIPT: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
};

function rangeCovers(ranges: ScriptRange[] | undefined, index: number): boolean {
  return Boolean(ranges?.some(([start, end]) => index >= start && index < end));
}

function mergeScriptRanges(ranges: ScriptRange[]): ScriptRange[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: ScriptRange[] = [];
  for (const range of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && prev[2] === range[2] && range[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], range[1]);
    } else {
      merged.push([range[0], range[1], range[2]]);
    }
  }
  return merged;
}

/** Map Unicode super/subscripts onto ordinary glyphs plus formatted script ranges. */
export function expandUnicodeScripts(
  text: string,
  ranges?: ScriptRange[],
): { text: string; ranges: ScriptRange[] | undefined } {
  let next = '';
  const extra: ScriptRange[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    const sup = UNICODE_SUPERSCRIPT[ch];
    const sub = UNICODE_SUBSCRIPT[ch];
    if (sup || sub) {
      const start = next.length;
      next += sup ?? sub;
      if (!rangeCovers(ranges, i)) {
        extra.push([start, next.length, sup ? 'sup' : 'sub']);
      }
      continue;
    }
    next += ch;
  }
  if (!extra.length) return { text: next, ranges };
  return { text: next, ranges: mergeScriptRanges([...(ranges ?? []), ...extra]) };
}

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
  const expanded = expandUnicodeScripts(text ?? '', ranges);
  const source = expanded.text;
  const runs = textRuns(source, expanded.ranges);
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
