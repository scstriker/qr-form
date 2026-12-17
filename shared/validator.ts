import { z } from 'zod';
import type {
  FieldSchema,
  FormTemplate,
  NormalizedAnswerValue,
  NormalizedSubmitPayload,
  SubmitFileRef,
} from './schema-types';

export type { NormalizedAnswerValue, NormalizedSubmitPayload } from './schema-types';

export const DEFAULT_TEXT_MAX_LENGTH = 200;
export const DEFAULT_TEXTAREA_MAX_LENGTH = 2000;
export const EXCEL_SAFE_TEXT_HARD_CAP = 32000;

export const DEFAULT_FILE_FIELD_MAX_COUNT = 1;
export const MAX_FILES_PER_FIELD_CAP = 5;
export const MAX_TOTAL_FILES_PER_SUBMISSION = 20;
export const MAX_PREVIOUS_RECEIPT_LENGTH = 64;

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRICT_DATE_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DECIMAL_STRING_REGEX = /^[+-]?\d+(?:\.\d+)?$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

export type ValidationSuccess = {
  success: true;
  data: NormalizedSubmitPayload;
};

export type ValidationFailure = {
  success: false;
  fieldErrors: Record<string, string>;
  message: string;
};

export type ValidationResult = ValidationSuccess | ValidationFailure;

function ensureIteiErrorPrefix(msg: string): string {
  const trimmed = msg.trim();
  if (trimmed.startsWith('错误：')) {
    return trimmed;
  }
  return `错误：${trimmed || '表单数据校验未通过'}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 严格校验 YYYY-MM-DD 公历真实日历日期（含平闰年及世纪闰年规则，与运行环境时区无关）。
 */
export function isValidIsoCalendarDate(value: string): boolean {
  const match = STRICT_DATE_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = daysInMonth[month - 1] ?? 31;
  return day <= maxDay;
}

function resolveEffectiveMaxLength(field: FieldSchema): number {
  const fallback =
    field.type === 'textarea' ? DEFAULT_TEXTAREA_MAX_LENGTH : DEFAULT_TEXT_MAX_LENGTH;
  const configured =
    typeof field.maxLength === 'number' && Number.isFinite(field.maxLength) && field.maxLength > 0
      ? Math.floor(field.maxLength)
      : fallback;
  return Math.min(configured, EXCEL_SAFE_TEXT_HARD_CAP);
}

function resolveEffectiveFileMaxCount(field: FieldSchema): number {
  const configured =
    typeof field.maxCount === 'number' && Number.isFinite(field.maxCount) && field.maxCount >= 1
      ? Math.floor(field.maxCount)
      : DEFAULT_FILE_FIELD_MAX_COUNT;
  return Math.min(configured, MAX_FILES_PER_FIELD_CAP);
}

function evaluateTextValue(
  field: FieldSchema,
  maxLen: number,
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    if (field.required) {
      return { ok: false, error: `错误：请填写「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  if (typeof raw !== 'string') {
    return { ok: false, error: `错误：「${field.label}」必须为文本格式` };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (field.required) {
      return { ok: false, error: `错误：请填写「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  if (trimmed.length > maxLen) {
    return {
      ok: false,
      error: `错误：「${field.label}」长度不能超过 ${maxLen} 个字符`,
    };
  }

  return { ok: true, value: trimmed };
}

function evaluateNumberValue(
  field: FieldSchema,
  raw: unknown,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    if (field.required) {
      return { ok: false, error: `错误：请填写「${field.label}」` };
    }
    return { ok: true, value: null };
  }

  let numericValue: number;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      if (field.required) {
        return { ok: false, error: `错误：请填写「${field.label}」` };
      }
      return { ok: true, value: null };
    }

    if (!DECIMAL_STRING_REGEX.test(trimmed)) {
      return { ok: false, error: `错误：「${field.label}」必须为有效数字` };
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: `错误：「${field.label}」数值超出有效范围` };
    }

    if (typeof field.precision === 'number' && Number.isFinite(field.precision)) {
      const maxDecimals = Math.max(0, Math.min(15, Math.floor(field.precision)));
      const dotIdx = trimmed.indexOf('.');
      const fracDigits = dotIdx === -1 ? 0 : trimmed.length - dotIdx - 1;
      if (fracDigits > maxDecimals) {
        return {
          ok: false,
          error:
            maxDecimals === 0
              ? `错误：「${field.label}」必须为整数`
              : `错误：「${field.label}」最多保留 ${maxDecimals} 位小数`,
        };
      }
    }

    numericValue = Object.is(parsed, -0) ? 0 : parsed;
  } else if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: `错误：「${field.label}」必须为有效数字` };
    }

    numericValue = Object.is(raw, -0) ? 0 : raw;

    if (typeof field.precision === 'number' && Number.isFinite(field.precision)) {
      const maxDecimals = Math.max(0, Math.min(15, Math.floor(field.precision)));
      if (Math.abs(numericValue) < 1e21) {
        const rounded = Number(numericValue.toFixed(maxDecimals));
        const tolerance = 64 * Number.EPSILON * Math.max(1, Math.abs(numericValue));
        if (Math.abs(numericValue - rounded) > tolerance) {
          return {
            ok: false,
            error:
              maxDecimals === 0
                ? `错误：「${field.label}」必须为整数`
                : `错误：「${field.label}」最多保留 ${maxDecimals} 位小数`,
          };
        }
        numericValue = Object.is(rounded, -0) ? 0 : rounded;
      }
    }
  } else {
    return { ok: false, error: `错误：「${field.label}」必须为有效数字` };
  }

  if (typeof field.min === 'number' && Number.isFinite(field.min) && numericValue < field.min) {
    return {
      ok: false,
      error: `错误：「${field.label}」不能小于 ${field.min}`,
    };
  }

  if (typeof field.max === 'number' && Number.isFinite(field.max) && numericValue > field.max) {
    return {
      ok: false,
      error: `错误：「${field.label}」不能大于 ${field.max}`,
    };
  }

  return { ok: true, value: numericValue };
}

function evaluateSingleChoice(
  field: FieldSchema,
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  const allowedValues = new Set((field.options ?? []).map((opt) => opt.value));

  if (raw === undefined || raw === null) {
    if (field.required) {
      return { ok: false, error: `错误：请选择「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  if (typeof raw !== 'string') {
    return { ok: false, error: `错误：「${field.label}」选项格式不正确` };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (field.required) {
      return { ok: false, error: `错误：请选择「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  const candidate = allowedValues.has(raw) ? raw : trimmed;
  if (!allowedValues.has(candidate)) {
    return { ok: false, error: `错误：「${field.label}」所选值不在允许范围内` };
  }

  return { ok: true, value: candidate };
}

function evaluateCheckbox(
  field: FieldSchema,
  raw: unknown,
): { ok: true; value: string[] } | { ok: false; error: string } {
  const allowedValues = new Set((field.options ?? []).map((opt) => opt.value));

  if (raw === undefined || raw === null) {
    if (field.required) {
      return { ok: false, error: `错误：请至少选择一项「${field.label}」` };
    }
    return { ok: true, value: [] };
  }

  if (!Array.isArray(raw)) {
    return { ok: false, error: `错误：「${field.label}」必须为多选数组` };
  }

  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: `错误：「${field.label}」选项值必须为字符串` };
    }
    const candidate = allowedValues.has(item) ? item : item.trim();
    if (!allowedValues.has(candidate)) {
      return { ok: false, error: `错误：「${field.label}」包含无效选项` };
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      deduped.push(candidate);
    }
  }

  if (field.required && deduped.length === 0) {
    return { ok: false, error: `错误：请至少选择一项「${field.label}」` };
  }

  return { ok: true, value: deduped };
}

function evaluateDate(
  field: FieldSchema,
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    if (field.required) {
      return { ok: false, error: `错误：请选择「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  if (typeof raw !== 'string') {
    return { ok: false, error: `错误：「${field.label}」日期格式必须为 YYYY-MM-DD` };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (field.required) {
      return { ok: false, error: `错误：请选择「${field.label}」` };
    }
    return { ok: true, value: '' };
  }

  if (!isValidIsoCalendarDate(trimmed)) {
    return { ok: false, error: `错误：「${field.label}」必须为合法公历日期（YYYY-MM-DD）` };
  }

  return { ok: true, value: trimmed };
}

function buildFieldZodSchema(field: FieldSchema) {
  switch (field.type) {
    case 'text':
    case 'textarea': {
      const maxLen = resolveEffectiveMaxLength(field);
      return z
        .unknown()
        .superRefine((raw, ctx) => {
          const res = evaluateTextValue(field, maxLen, raw);
          if (!res.ok) ctx.addIssue({ code: 'custom', message: res.error });
        })
        .transform((raw): NormalizedAnswerValue => {
          const res = evaluateTextValue(field, maxLen, raw);
          return res.ok ? res.value : '';
        });
    }
    case 'number':
      return z
        .unknown()
        .superRefine((raw, ctx) => {
          const res = evaluateNumberValue(field, raw);
          if (!res.ok) ctx.addIssue({ code: 'custom', message: res.error });
        })
        .transform((raw): NormalizedAnswerValue => {
          const res = evaluateNumberValue(field, raw);
          return res.ok ? res.value : null;
        });
    case 'radio':
    case 'select':
      return z
        .unknown()
        .superRefine((raw, ctx) => {
          const res = evaluateSingleChoice(field, raw);
          if (!res.ok) ctx.addIssue({ code: 'custom', message: res.error });
        })
        .transform((raw): NormalizedAnswerValue => {
          const res = evaluateSingleChoice(field, raw);
          return res.ok ? res.value : '';
        });
    case 'checkbox':
      return z
        .unknown()
        .superRefine((raw, ctx) => {
          const res = evaluateCheckbox(field, raw);
          if (!res.ok) ctx.addIssue({ code: 'custom', message: res.error });
        })
        .transform((raw): NormalizedAnswerValue => {
          const res = evaluateCheckbox(field, raw);
          return res.ok ? res.value : [];
        });
    case 'date':
      return z
        .unknown()
        .superRefine((raw, ctx) => {
          const res = evaluateDate(field, raw);
          if (!res.ok) ctx.addIssue({ code: 'custom', message: res.error });
        })
        .transform((raw): NormalizedAnswerValue => {
          const res = evaluateDate(field, raw);
          return res.ok ? res.value : '';
        });
    case 'file':
      return z.unknown().transform((): NormalizedAnswerValue => null);
  }
}

/**
 * 基于 `FormTemplate` 动态构建前后端同构的提交载荷 Zod 校验器（零硬编码字段名）。
 */
export function validateSubmissionPayload(
  template: FormTemplate,
  input: unknown,
): ValidationResult {
  if (!isPlainRecord(input)) {
    return {
      success: false,
      fieldErrors: { _form: '错误：提交请求体必须为 JSON 对象' },
      message: '错误：提交请求体必须为 JSON 对象',
    };
  }

  const rawAnswers = input.answers;
  if (!isPlainRecord(rawAnswers)) {
    return {
      success: false,
      fieldErrors: { _form: '错误：缺少有效的 answers 字段对象' },
      message: '错误：缺少有效的 answers 字段对象',
    };
  }

  const answerShape: Record<string, ReturnType<typeof buildFieldZodSchema>> = {};
  const fileFields: FieldSchema[] = [];
  const fileFieldMap = new Map<string, FieldSchema>();

  for (const field of template.fields) {
    if (field.type === 'file') {
      fileFields.push(field);
      fileFieldMap.set(field.id, field);
    } else {
      answerShape[field.id] = buildFieldZodSchema(field);
    }
  }

  const answersSchema = z.object(answerShape);
  const fieldErrors: Record<string, string> = Object.create(null) as Record<string, string>;

  // Safely copy own keys to avoid prototype pollution keys like __proto__
  const safeAnswersInput: Record<string, unknown> = {};
  for (const field of template.fields) {
    if (field.type !== 'file' && Object.prototype.hasOwnProperty.call(rawAnswers, field.id)) {
      safeAnswersInput[field.id] = rawAnswers[field.id];
    }
  }

  const parsedAnswers = answersSchema.safeParse(safeAnswersInput);
  const normalizedAnswers: Record<string, NormalizedAnswerValue> = {};

  if (!parsedAnswers.success) {
    for (const issue of parsedAnswers.error.issues) {
      const key = typeof issue.path[0] === 'string' ? issue.path[0] : '_form';
      if (!fieldErrors[key]) {
        fieldErrors[key] = ensureIteiErrorPrefix(issue.message);
      }
    }
  } else {
    for (const field of template.fields) {
      if (field.type !== 'file') {
        normalizedAnswers[field.id] = parsedAnswers.data[field.id] ?? null;
      }
    }
  }

  // Validate files array
  const rawFiles = input.files === undefined ? [] : input.files;
  const normalizedFiles: SubmitFileRef[] = [];

  if (!Array.isArray(rawFiles)) {
    fieldErrors._files = '错误：附件列表必须为数组格式';
  } else if (rawFiles.length > MAX_TOTAL_FILES_PER_SUBMISSION) {
    fieldErrors._files = `错误：单次提交附件总数不能超过 ${MAX_TOTAL_FILES_PER_SUBMISSION} 个`;
  } else {
    const seenFileIds = new Set<string>();
    const countsByField = new Map<string, number>();

    for (const item of rawFiles) {
      if (!isPlainRecord(item)) {
        fieldErrors._files = '错误：附件项必须为包含 fileId 与 fieldId 的对象';
        break;
      }
      const rawFileId = item.fileId;
      const rawFieldId = item.fieldId;

      if (typeof rawFileId !== 'string' || !UUID_V4_REGEX.test(rawFileId.trim())) {
        const errKey = typeof rawFieldId === 'string' && fileFieldMap.has(rawFieldId.trim())
          ? rawFieldId.trim()
          : '_files';
        fieldErrors[errKey] = '错误：附件标识 fileId 必须为合法的 UUIDv4';
        continue;
      }

      if (typeof rawFieldId !== 'string' || rawFieldId.trim().length === 0) {
        fieldErrors._files = '错误：附件字段标识 fieldId 不能为空';
        continue;
      }

      const cleanFieldId = rawFieldId.trim();
      const targetField = fileFieldMap.get(cleanFieldId);
      if (!targetField) {
        fieldErrors[cleanFieldId] = `错误：字段「${cleanFieldId}」不是有效的附件题`;
        continue;
      }

      const cleanFileId = rawFileId.trim().toLowerCase();
      if (seenFileIds.has(cleanFileId)) {
        fieldErrors[cleanFieldId] = `错误：「${targetField.label}」存在重复引用的附件标识`;
        continue;
      }
      seenFileIds.add(cleanFileId);

      const nextCount = (countsByField.get(cleanFieldId) ?? 0) + 1;
      countsByField.set(cleanFieldId, nextCount);
      normalizedFiles.push({ fileId: cleanFileId, fieldId: cleanFieldId });
    }

    for (const fileField of fileFields) {
      const count = countsByField.get(fileField.id) ?? 0;
      const maxCount = resolveEffectiveFileMaxCount(fileField);
      if (fileField.required && count < 1 && !fieldErrors[fileField.id]) {
        fieldErrors[fileField.id] = `错误：请上传「${fileField.label}」`;
      } else if (count > maxCount && !fieldErrors[fileField.id]) {
        fieldErrors[fileField.id] = `错误：「${fileField.label}」最多只能上传 ${maxCount} 个附件`;
      }
    }
  }

  // Validate previousReceipt
  let normalizedPreviousReceipt: string | null = null;
  if (input.previousReceipt !== undefined && input.previousReceipt !== null) {
    if (typeof input.previousReceipt !== 'string') {
      fieldErrors.previousReceipt = '错误：前序回执号格式无效';
    } else {
      const trimmedPrev = input.previousReceipt.trim();
      if (trimmedPrev.length > 0) {
        if (
          trimmedPrev.length > MAX_PREVIOUS_RECEIPT_LENGTH ||
          CONTROL_CHAR_REGEX.test(trimmedPrev)
        ) {
          fieldErrors.previousReceipt = `错误：前序回执号长度不能超过 ${MAX_PREVIOUS_RECEIPT_LENGTH} 个字符且不能包含控制字符`;
        } else {
          normalizedPreviousReceipt = trimmedPrev;
        }
      }
    }
  }

  const errorKeys = Object.keys(fieldErrors);
  if (errorKeys.length > 0) {
    // Preserve template field ordering when selecting primary error message
    let firstMessage = '';
    for (const field of template.fields) {
      if (fieldErrors[field.id]) {
        firstMessage = fieldErrors[field.id]!;
        break;
      }
    }
    if (!firstMessage) {
      firstMessage = fieldErrors[errorKeys[0]!] ?? '错误：表单数据校验未通过';
    }

    const plainErrors: Record<string, string> = {};
    for (const k of errorKeys) {
      plainErrors[k] = fieldErrors[k]!;
    }

    return {
      success: false,
      fieldErrors: plainErrors,
      message: ensureIteiErrorPrefix(firstMessage),
    };
  }

  return {
    success: true,
    data: {
      answers: normalizedAnswers,
      files: normalizedFiles,
      previousReceipt: normalizedPreviousReceipt,
    },
  };
}
