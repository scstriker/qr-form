import type { MedicalSubmissionAnswers, ScriptMap, ScriptRange } from './schema-types';
import { HOSPITAL_DEMAND_FIELD_DEFS, TECHNICAL_FIELD_DEFS } from './template';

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

/** A common, HTML-free representation for the editor, read-only views and exports. */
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

function businessFields(answers: MedicalSubmissionAnswers) {
  const fields = new Map<string, string>();
  if (answers.enterpriseType === 'hospital') {
    answers.demands.forEach((item, i) => {
      for (const def of HOSPITAL_DEMAND_FIELD_DEFS) {
        if (def.control === 'radio') continue;
        if (def.key === 'brandAndYear' && item.currentOrigin === '暂未配置') continue;
        fields.set('demands.' + i + '.' + def.key, item[def.key]);
      }
    });
  } else {
    fields.set('productName', answers.productName);
    if (answers.enterpriseType === 'part') fields.set('supportingMachine', answers.supportingMachine);
    for (const { key } of TECHNICAL_FIELD_DEFS) {
      if (answers.enterpriseType === 'part') fields.set('part.' + key, answers.part[key]);
      else {
        fields.set('whole.' + key, answers.whole[key]);
        answers.subforms.forEach((sub, i) => fields.set('subforms.' + i + '.' + key, sub[key]));
      }
    }
  }
  return fields;
}

// Map boundaries through the validator's trim, CRLF conversion and whitespace collapse.
// Only whitespace can change. A mark entirely inside stripped whitespace disappears.
function alignRanges(raw: string, clean: string, ranges: ScriptRange[]): ScriptRange[] {
  if (raw === clean) return ranges;
  const offsets = [0];
  let j = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\r' && raw[i + 1] === '\n') {
      offsets.push(j);
      continue;
    }
    if (raw[i] === clean[j] || (/\s/.test(raw[i]) && /\s/.test(clean.charAt(j)))) j++;
    offsets.push(j);
  }
  return ranges.flatMap(([start, end, kind]): ScriptRange[] =>
    offsets[start] < offsets[end] ? [[offsets[start], offsets[end], kind]] : []);
}

/** Only accept ranges on real business fields of this particular submission. */
export function normalizeScripts(
  raw: Record<string, unknown>,
  answers: MedicalSubmissionAnswers,
): ScriptMap | null {
  const scripts = raw.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return null;
  const fields = businessFields(answers);
  const result: ScriptMap = {};
  for (const [path, ranges] of Object.entries(scripts)) {
    const clean = fields.get(path);
    if (clean === undefined) return null;
    const value = path.split('.').reduce<unknown>(
      (obj, key) => (obj as Record<string, unknown>)?.[key], raw);
    if (typeof value !== 'string' || !validRanges(value, ranges)) return null;
    const aligned = alignRanges(value, clean, ranges);
    if (aligned.length) result[path] = aligned;
  }
  return result;
}
