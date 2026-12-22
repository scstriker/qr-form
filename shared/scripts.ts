import type { ScriptRange } from './schema-types';

export type TextRun = { text: string; script?: 'sup' | 'sub' };

function splitsPair(text: string, offset: number) {
  return /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) &&
    /[\uDC00-\uDFFF]/.test(text.charAt(offset));
}

function validRanges(text: string, ranges: unknown): ranges is ScriptRange[] {
  if (!Array.isArray(ranges) || ranges.length > text.length) return false;
  let last = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 3) return false;
    const [start, end, kind] = range;
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        start < last || end <= start || end > text.length ||
        (kind !== 'sup' && kind !== 'sub') ||
        splitsPair(text, start) || splitsPair(text, end)) return false;
    last = end;
  }
  return true;
}

/** Split text into ordinary and script runs for PDF layout of Unicode super/subscripts. */
export function textRuns(text: string, ranges?: ScriptRange[]): TextRun[] {
  if (!ranges?.length || !validRanges(text, ranges)) return [{ text }];
  const runs: TextRun[] = [];
  let cursor = 0;
  for (const [start, end, script] of ranges) {
    if (cursor < start) runs.push({ text: text.slice(cursor, start) });
    runs.push({ text: text.slice(start, end), script });
    cursor = end;
  }
  if (cursor < text.length) runs.push({ text: text.slice(cursor) });
  return runs;
}
