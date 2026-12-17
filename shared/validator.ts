import { z } from 'zod';
import type {
  EnterpriseType,
  FormTemplate,
  MedicalCategory,
  NormalizedAnswerValue,
  NormalizedSubmitPayload,
  PartSubmissionAnswers,
  ProductType,
  Step1RegistrationData,
  SubmitFileRef,
  TechnicalFields,
  WholeSubformItem,
  WholeSubmissionAnswers,
} from './schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  MAX_SUBFORMS_COUNT,
  MEDICAL_TEMPLATE_VERSION,
  PART_CATEGORIES,
  PRODUCT_TYPE_OPTIONS,
  TECHNICAL_FIELD_DEFS,
  type TechnicalFieldDef,
  WHOLE_SUBFORM_CATEGORIES,
} from './template';

export type {
  NormalizedAnswerValue,
  NormalizedSubmitPayload,
  Step1RegistrationData,
} from './schema-types';

export const MAX_ENTERPRISE_NAME_LENGTH = 80;
export const MAX_CONTACT_NAME_LENGTH = 30;
export const MAX_PRODUCT_NAME_LENGTH = 200;
export const MAX_SUPPORTING_MACHINE_LENGTH = 300;
export const MAX_EVIDENCE_FILES_COUNT = 1;

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRICT_DATE_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MAINLAND_MOBILE_PHONE_REGEX = /^1[3-9]\d{9}$/;
const LINE_BREAK_REGEX = /[\r\n]/;
// eslint-disable-next-line no-control-regex
const SINGLE_LINE_CTRL_REGEX = /[\u0000-\u001F\u007F]/;
// eslint-disable-next-line no-control-regex
const MULTILINE_DISALLOWED_CTRL_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const OUTER_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'answers',
  'files',
  'previousReceipt',
]);

const FILE_ITEM_ALLOWED_KEYS: ReadonlySet<string> = new Set(['fileId', 'fieldId']);

const WHOLE_ANSWERS_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'templateVersion',
  'enterpriseType',
  'enterprise',
  'contactName',
  'phone',
  'productName',
  'productType',
  'whole',
  'subforms',
]);

const PART_ANSWERS_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'templateVersion',
  'enterpriseType',
  'enterprise',
  'contactName',
  'phone',
  'productName',
  'category',
  'supportingMachine',
  'part',
]);

const TECHNICAL_ALLOWED_KEYS: ReadonlySet<string> = new Set(
  TECHNICAL_FIELD_DEFS.map((d) => d.key),
);

const SUBFORM_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'category',
  ...TECHNICAL_FIELD_DEFS.map((d) => d.key),
]);

const PRODUCT_TYPE_SET: ReadonlySet<string> = new Set(
  PRODUCT_TYPE_OPTIONS.map((opt) => opt.value),
);
const WHOLE_SUBFORM_CATEGORY_SET: ReadonlySet<string> = new Set(
  WHOLE_SUBFORM_CATEGORIES,
);
const PART_CATEGORY_SET: ReadonlySet<string> = new Set(PART_CATEGORIES);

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

export type Step1ValidationSuccess = {
  success: true;
  data: Step1RegistrationData;
};

export type Step1ValidationFailure = {
  success: false;
  fieldErrors: Record<string, string>;
  message: string;
};

export type Step1ValidationResult = Step1ValidationSuccess | Step1ValidationFailure;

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

function sanitizeErrorKey(rawKey: string): string {
  if (
    rawKey === '__proto__' ||
    rawKey === 'prototype' ||
    rawKey === 'constructor'
  ) {
    return `_invalid_${rawKey}`;
  }
  return rawKey;
}

function recordError(
  bag: Record<string, string>,
  rawKey: string,
  message: string,
): void {
  const key = sanitizeErrorKey(rawKey);
  if (!Object.prototype.hasOwnProperty.call(bag, key)) {
    bag[key] = ensureIteiErrorPrefix(message);
  }
}

/**
 * 严格校验 YYYY-MM-DD 公历真实日历日期（保留通用日期工具导出）。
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

/* ==========================================================================
 * 原子字段 Zod Schema 构造器
 * ========================================================================== */

function buildSingleLineRequiredSchema(options: {
  label: string;
  maxLength: number;
  collapseInternalWhitespace?: boolean;
}) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (raw === undefined || raw === null) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：请填写「${options.label}」`,
        });
        return;
      }
      if (typeof raw !== 'string') {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」必须为文本格式`,
        });
        return;
      }
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：请填写「${options.label}」`,
        });
        return;
      }
      if (LINE_BREAK_REGEX.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」须为单行文本，不能包含换行`,
        });
        return;
      }
      const normalized = options.collapseInternalWhitespace
        ? trimmed.replace(/\s+/g, ' ')
        : trimmed;
      if (SINGLE_LINE_CTRL_REGEX.test(normalized)) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」包含非法控制字符`,
        });
        return;
      }
      if (normalized.length > options.maxLength) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」长度不能超过 ${options.maxLength} 个字符`,
        });
      }
    })
    .transform((raw): string => {
      if (typeof raw !== 'string') return '';
      const trimmed = raw.trim();
      return options.collapseInternalWhitespace
        ? trimmed.replace(/\s+/g, ' ')
        : trimmed;
    });
}

function buildMultilineTextSchema(options: {
  label: string;
  required: boolean;
  maxLength: number;
}) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (raw === undefined || raw === null) {
        if (options.required) {
          ctx.addIssue({
            code: 'custom',
            message: `错误：请填写「${options.label}」`,
          });
        }
        return;
      }
      if (typeof raw !== 'string') {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」必须为文本格式`,
        });
        return;
      }
      const normalizedNewlines = raw.replace(/\r\n?/g, '\n');
      const trimmed = normalizedNewlines.trim();
      if (trimmed.length === 0) {
        if (options.required) {
          ctx.addIssue({
            code: 'custom',
            message: `错误：请填写「${options.label}」`,
          });
        }
        return;
      }
      if (MULTILINE_DISALLOWED_CTRL_REGEX.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」包含非法控制字符`,
        });
        return;
      }
      if (trimmed.length > options.maxLength) {
        ctx.addIssue({
          code: 'custom',
          message: `错误：「${options.label}」长度不能超过 ${options.maxLength} 个字符`,
        });
      }
    })
    .transform((raw): string => {
      if (typeof raw !== 'string') return '';
      return raw.replace(/\r\n?/g, '\n').trim();
    });
}

const enterpriseTypeZod = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (raw !== 'whole' && raw !== 'part') {
      ctx.addIssue({
        code: 'custom',
        message: '错误：请选择企业类型（整机企业或零部件企业）',
      });
    }
  })
  .transform((raw): EnterpriseType => (raw === 'part' ? 'part' : 'whole'));

const enterpriseNameZod = buildSingleLineRequiredSchema({
  label: '企业名称',
  maxLength: MAX_ENTERPRISE_NAME_LENGTH,
  collapseInternalWhitespace: true,
});

const contactNameZod = buildSingleLineRequiredSchema({
  label: '联系人姓名',
  maxLength: MAX_CONTACT_NAME_LENGTH,
  collapseInternalWhitespace: false,
});

const phoneZod = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (raw === undefined || raw === null) {
      ctx.addIssue({ code: 'custom', message: '错误：请填写「联系电话」' });
      return;
    }
    if (typeof raw !== 'string') {
      ctx.addIssue({ code: 'custom', message: '错误：「联系电话」必须为字符串格式' });
      return;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      ctx.addIssue({ code: 'custom', message: '错误：请填写「联系电话」' });
      return;
    }
    if (!MAINLAND_MOBILE_PHONE_REGEX.test(trimmed)) {
      ctx.addIssue({
        code: 'custom',
        message: '错误：「联系电话」须为有效的 11 位手机号码',
      });
    }
  })
  .transform((raw): string => (typeof raw === 'string' ? raw.trim() : ''));

const productNameZod = buildSingleLineRequiredSchema({
  label: '产品名称',
  maxLength: MAX_PRODUCT_NAME_LENGTH,
  collapseInternalWhitespace: false,
});

const productTypeZod = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (typeof raw !== 'string' || !PRODUCT_TYPE_SET.has(raw)) {
      ctx.addIssue({
        code: 'custom',
        message: '错误：请选择产品类型（短板产品或创新产品）',
      });
    }
  })
  .transform((raw): ProductType => (raw === '创新产品' ? '创新产品' : '短板产品'));

const wholeSubformCategoryZod = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (typeof raw !== 'string' || !WHOLE_SUBFORM_CATEGORY_SET.has(raw)) {
      ctx.addIssue({
        code: 'custom',
        message: '错误：请选择有效的配套产品所属环节类别',
      });
    }
  })
  .transform((raw): MedicalCategory => raw as MedicalCategory);

const partCategoryZod = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (typeof raw !== 'string' || !PART_CATEGORY_SET.has(raw)) {
      ctx.addIssue({
        code: 'custom',
        message: '错误：请选择有效的所属环节类别',
      });
    }
  })
  .transform((raw): MedicalCategory => raw as MedicalCategory);

const supportingMachineZod = buildMultilineTextSchema({
  label: '配套整机产品',
  required: true,
  maxLength: MAX_SUPPORTING_MACHINE_LENGTH,
});

const step1ObjectZod = z.object({
  enterpriseType: enterpriseTypeZod,
  enterprise: enterpriseNameZod,
  contactName: contactNameZod,
  phone: phoneZod,
});

function buildTechnicalFieldZodMap(): Record<
  TechnicalFieldDef['key'],
  ReturnType<typeof buildMultilineTextSchema>
> {
  const shape = {} as Record<
    TechnicalFieldDef['key'],
    ReturnType<typeof buildMultilineTextSchema>
  >;
  for (const def of TECHNICAL_FIELD_DEFS) {
    shape[def.key] = buildMultilineTextSchema({
      label: def.label,
      required: def.required,
      maxLength: def.maxLength,
    });
  }
  return shape;
}

const technicalFieldsZod = z.object(buildTechnicalFieldZodMap());

const wholeSubformItemZod = z.object({
  category: wholeSubformCategoryZod,
  ...buildTechnicalFieldZodMap(),
});

/* ==========================================================================
 * 第 1 步：企业类型与联系人登记即时校验（前端“下一步”调用）
 * ========================================================================== */

export function validateStep1Registration(input: unknown): Step1ValidationResult {
  if (!isPlainRecord(input)) {
    return {
      success: false,
      fieldErrors: { _form: '错误：填报单位登记信息格式无效' },
      message: '错误：填报单位登记信息格式无效',
    };
  }

  const safeInput = {
    enterpriseType: Object.prototype.hasOwnProperty.call(input, 'enterpriseType')
      ? input.enterpriseType
      : undefined,
    enterprise: Object.prototype.hasOwnProperty.call(input, 'enterprise')
      ? input.enterprise
      : undefined,
    contactName: Object.prototype.hasOwnProperty.call(input, 'contactName')
      ? input.contactName
      : undefined,
    phone: Object.prototype.hasOwnProperty.call(input, 'phone')
      ? input.phone
      : undefined,
  };

  const parsed = step1ObjectZod.safeParse(safeInput);
  if (parsed.success) {
    return {
      success: true,
      data: parsed.data,
    };
  }

  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const pathKey = issue.path.map(String).join('.') || '_form';
    recordError(fieldErrors, pathKey, issue.message);
  }

  const orderedKeys = ['enterpriseType', 'enterprise', 'contactName', 'phone'];
  let primaryMessage = '';
  for (const key of orderedKeys) {
    if (fieldErrors[key]) {
      primaryMessage = fieldErrors[key]!;
      break;
    }
  }
  if (!primaryMessage) {
    const firstKey = Object.keys(fieldErrors)[0];
    primaryMessage =
      (firstKey ? fieldErrors[firstKey] : undefined) ?? '错误：填报单位登记校验未通过';
  }

  return {
    success: false,
    fieldErrors,
    message: ensureIteiErrorPrefix(primaryMessage),
  };
}

/* ==========================================================================
 * 全量提交同构校验（前后端共用）
 * ========================================================================== */

function validateTechnicalObjectBlock(
  rawBlock: unknown,
  pathPrefix: string,
  blockLabel: string,
  fieldErrors: Record<string, string>,
): TechnicalFields | null {
  if (!isPlainRecord(rawBlock)) {
    recordError(fieldErrors, pathPrefix, `错误：缺少有效的${blockLabel}对象`);
    return null;
  }

  for (const ownKey of Object.keys(rawBlock)) {
    if (!TECHNICAL_ALLOWED_KEYS.has(ownKey)) {
      recordError(
        fieldErrors,
        `${pathPrefix}.${ownKey}`,
        `错误：${blockLabel}包含未允许的字段「${ownKey}」`,
      );
    }
  }

  const safeTechInput: Record<string, unknown> = {};
  for (const def of TECHNICAL_FIELD_DEFS) {
    if (Object.prototype.hasOwnProperty.call(rawBlock, def.key)) {
      safeTechInput[def.key] = rawBlock[def.key];
    }
  }

  const parsed = technicalFieldsZod.safeParse(safeTechInput);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const subKey = issue.path.map(String).join('.');
      const fullPath = subKey ? `${pathPrefix}.${subKey}` : pathPrefix;
      recordError(fieldErrors, fullPath, issue.message);
    }
    return null;
  }

  return parsed.data;
}

export function validateSubmissionPayload(
  template: FormTemplate,
  rawPayload: unknown,
): ValidationResult {
  if (!isPlainRecord(rawPayload)) {
    return {
      success: false,
      fieldErrors: { _form: '错误：提交请求体必须为 JSON 对象' },
      message: '错误：提交请求体必须为 JSON 对象',
    };
  }

  const fieldErrors: Record<string, string> = {};

  // 1. 外层严格只允许 { answers, files, previousReceipt? }
  for (const outerKey of Object.keys(rawPayload)) {
    if (!OUTER_ALLOWED_KEYS.has(outerKey)) {
      recordError(
        fieldErrors,
        outerKey,
        `错误：提交请求体包含未允许的顶层字段「${outerKey}」`,
      );
    }
  }

  // 2. previousReceipt 校验：非空字符串一律拒绝；undefined / null / '' 标准化为 null
  if (
    Object.prototype.hasOwnProperty.call(rawPayload, 'previousReceipt') &&
    rawPayload.previousReceipt !== undefined &&
    rawPayload.previousReceipt !== null
  ) {
    if (typeof rawPayload.previousReceipt !== 'string') {
      recordError(
        fieldErrors,
        'previousReceipt',
        '错误：previousReceipt 字段格式无效',
      );
    } else if (rawPayload.previousReceipt.trim().length > 0) {
      recordError(
        fieldErrors,
        'previousReceipt',
        '错误：当前征集不支持传入旧回执号 previousReceipt',
      );
    }
  }

  // 3. files 校验：必须为数组，长度 0 或 1，元素严格为 { fileId: UUIDv4, fieldId: 'evidenceZip' }
  const validTemplateFileIds = new Set(
    template.fields
      .filter((f) => f.type === 'file' && f.id === EVIDENCE_ZIP_FIELD_ID)
      .map((f) => f.id),
  );
  const normalizedFiles: SubmitFileRef[] = [];

  if (!Object.prototype.hasOwnProperty.call(rawPayload, 'files') || !Array.isArray(rawPayload.files)) {
    recordError(fieldErrors, 'files', '错误：附件列表 files 必须为数组格式');
  } else {
    const rawFiles = rawPayload.files;
    if (rawFiles.length > MAX_EVIDENCE_FILES_COUNT) {
      recordError(
        fieldErrors,
        'files',
        `错误：证明材料压缩包最多仅允许上传 ${MAX_EVIDENCE_FILES_COUNT} 个文件`,
      );
    } else if (rawFiles.length === 1) {
      const fileItem = rawFiles[0];
      if (!isPlainRecord(fileItem)) {
        recordError(
          fieldErrors,
          'files',
          '错误：附件项必须为包含 fileId 与 fieldId 的对象',
        );
      } else {
        const itemKeys = Object.keys(fileItem);
        const hasUnexpectedFileKey = itemKeys.some(
          (k) => !FILE_ITEM_ALLOWED_KEYS.has(k),
        );
        if (hasUnexpectedFileKey) {
          recordError(
            fieldErrors,
            'files',
            '错误：附件项仅允许包含 fileId 与 fieldId 字段',
          );
        } else {
          const rawFileId = fileItem.fileId;
          const rawFieldId = fileItem.fieldId;

          if (typeof rawFileId !== 'string' || !UUID_V4_REGEX.test(rawFileId.trim())) {
            recordError(
              fieldErrors,
              'files',
              '错误：附件标识 fileId 必须为合法的 UUIDv4',
            );
          } else if (typeof rawFieldId !== 'string' || rawFieldId.trim().length === 0) {
            recordError(fieldErrors, 'files', '错误：附件字段标识 fieldId 不能为空');
          } else {
            const cleanFieldId = rawFieldId.trim();
            if (!validTemplateFileIds.has(cleanFieldId)) {
              recordError(
                fieldErrors,
                'files',
                `错误：附件字段标识必须为「${EVIDENCE_ZIP_FIELD_ID}」`,
              );
            } else {
              normalizedFiles.push({
                fileId: rawFileId.trim().toLowerCase(),
                fieldId: cleanFieldId,
              });
            }
          }
        }
      }
    }
  }

  // 4. answers 校验：严禁跨侧字段污染、额外主产品数组或任何未知键
  const rawAnswers = rawPayload.answers;
  if (!isPlainRecord(rawAnswers)) {
    recordError(fieldErrors, 'answers', '错误：缺少有效的 answers 对象');
    const firstMsg =
      fieldErrors[Object.keys(fieldErrors)[0] ?? 'answers'] ??
      '错误：缺少有效的 answers 对象';
    return {
      success: false,
      fieldErrors,
      message: ensureIteiErrorPrefix(firstMsg),
    };
  }

  if (
    Object.prototype.hasOwnProperty.call(rawAnswers, 'templateVersion') &&
    rawAnswers.templateVersion !== undefined &&
    rawAnswers.templateVersion !== MEDICAL_TEMPLATE_VERSION
  ) {
    recordError(
      fieldErrors,
      'templateVersion',
      `错误：模板版本必须为「${MEDICAL_TEMPLATE_VERSION}」`,
    );
  }

  const step1Result = validateStep1Registration(rawAnswers);
  if (!step1Result.success) {
    for (const [k, msg] of Object.entries(step1Result.fieldErrors)) {
      recordError(fieldErrors, k, msg);
    }
  }

  const parsedProductName = productNameZod.safeParse(
    Object.prototype.hasOwnProperty.call(rawAnswers, 'productName')
      ? rawAnswers.productName
      : undefined,
  );
  if (!parsedProductName.success) {
    for (const issue of parsedProductName.error.issues) {
      recordError(fieldErrors, 'productName', issue.message);
    }
  }

  const rawEnterpriseType = rawAnswers.enterpriseType;
  let normalizedWholeAnswers: WholeSubmissionAnswers | null = null;
  let normalizedPartAnswers: PartSubmissionAnswers | null = null;

  if (rawEnterpriseType === 'whole') {
    for (const ownKey of Object.keys(rawAnswers)) {
      if (!WHOLE_ANSWERS_ALLOWED_KEYS.has(ownKey)) {
        recordError(
          fieldErrors,
          ownKey,
          `错误：整机企业填报不允许包含字段「${ownKey}」`,
        );
      }
    }

    const parsedProductType = productTypeZod.safeParse(
      Object.prototype.hasOwnProperty.call(rawAnswers, 'productType')
        ? rawAnswers.productType
        : undefined,
    );
    if (!parsedProductType.success) {
      for (const issue of parsedProductType.error.issues) {
        recordError(fieldErrors, 'productType', issue.message);
      }
    }

    const normalizedWholeBlock = validateTechnicalObjectBlock(
      Object.prototype.hasOwnProperty.call(rawAnswers, 'whole')
        ? rawAnswers.whole
        : undefined,
      'whole',
      '整机技术指标',
      fieldErrors,
    );

    const rawSubforms = Object.prototype.hasOwnProperty.call(rawAnswers, 'subforms')
      ? rawAnswers.subforms
      : undefined;
    const normalizedSubforms: WholeSubformItem[] = [];

    if (!Array.isArray(rawSubforms)) {
      recordError(
        fieldErrors,
        'subforms',
        '错误：配套产品列表 subforms 必须为数组格式',
      );
    } else if (rawSubforms.length > MAX_SUBFORMS_COUNT) {
      recordError(
        fieldErrors,
        'subforms',
        `错误：配套产品子表单数量不能超过 ${MAX_SUBFORMS_COUNT} 项`,
      );
    } else {
      for (let i = 0; i < rawSubforms.length; i += 1) {
        const rawItem = rawSubforms[i];
        const rowPrefix = `subforms.${i}`;
        if (!isPlainRecord(rawItem)) {
          recordError(
            fieldErrors,
            rowPrefix,
            `错误：第 ${i + 1} 项配套子表单格式无效`,
          );
          continue;
        }

        for (const itemKey of Object.keys(rawItem)) {
          if (!SUBFORM_ALLOWED_KEYS.has(itemKey)) {
            recordError(
              fieldErrors,
              `${rowPrefix}.${itemKey}`,
              `错误：第 ${i + 1} 项配套子表单包含未允许的字段「${itemKey}」`,
            );
          }
        }

        const safeItemInput: Record<string, unknown> = {
          category: Object.prototype.hasOwnProperty.call(rawItem, 'category')
            ? rawItem.category
            : undefined,
        };
        for (const def of TECHNICAL_FIELD_DEFS) {
          if (Object.prototype.hasOwnProperty.call(rawItem, def.key)) {
            safeItemInput[def.key] = rawItem[def.key];
          }
        }

        const parsedItem = wholeSubformItemZod.safeParse(safeItemInput);
        if (!parsedItem.success) {
          for (const issue of parsedItem.error.issues) {
            const subPath = issue.path.map(String).join('.');
            const fullKey = subPath ? `${rowPrefix}.${subPath}` : rowPrefix;
            recordError(fieldErrors, fullKey, issue.message);
          }
        } else {
          normalizedSubforms.push(parsedItem.data);
        }
      }
    }

    if (
      Object.keys(fieldErrors).length === 0 &&
      step1Result.success &&
      parsedProductName.success &&
      parsedProductType.success &&
      normalizedWholeBlock !== null
    ) {
      normalizedWholeAnswers = {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'whole',
        enterprise: step1Result.data.enterprise,
        contactName: step1Result.data.contactName,
        phone: step1Result.data.phone,
        productName: parsedProductName.data,
        productType: parsedProductType.data,
        whole: normalizedWholeBlock,
        subforms: normalizedSubforms,
      };
    }
  } else if (rawEnterpriseType === 'part') {
    for (const ownKey of Object.keys(rawAnswers)) {
      if (!PART_ANSWERS_ALLOWED_KEYS.has(ownKey)) {
        recordError(
          fieldErrors,
          ownKey,
          `错误：零部件企业填报不允许包含字段「${ownKey}」`,
        );
      }
    }

    const parsedCategory = partCategoryZod.safeParse(
      Object.prototype.hasOwnProperty.call(rawAnswers, 'category')
        ? rawAnswers.category
        : undefined,
    );
    if (!parsedCategory.success) {
      for (const issue of parsedCategory.error.issues) {
        recordError(fieldErrors, 'category', issue.message);
      }
    }

    const parsedSupportingMachine = supportingMachineZod.safeParse(
      Object.prototype.hasOwnProperty.call(rawAnswers, 'supportingMachine')
        ? rawAnswers.supportingMachine
        : undefined,
    );
    if (!parsedSupportingMachine.success) {
      for (const issue of parsedSupportingMachine.error.issues) {
        recordError(fieldErrors, 'supportingMachine', issue.message);
      }
    }

    const normalizedPartBlock = validateTechnicalObjectBlock(
      Object.prototype.hasOwnProperty.call(rawAnswers, 'part')
        ? rawAnswers.part
        : undefined,
      'part',
      '零部件技术指标',
      fieldErrors,
    );

    if (
      Object.keys(fieldErrors).length === 0 &&
      step1Result.success &&
      parsedProductName.success &&
      parsedCategory.success &&
      parsedSupportingMachine.success &&
      normalizedPartBlock !== null
    ) {
      normalizedPartAnswers = {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'part',
        enterprise: step1Result.data.enterprise,
        contactName: step1Result.data.contactName,
        phone: step1Result.data.phone,
        productName: parsedProductName.data,
        category: parsedCategory.data,
        supportingMachine: parsedSupportingMachine.data,
        part: normalizedPartBlock,
      };
    }
  } else {
    // enterpriseType 非法时仍拦截显式禁止的污染字段
    const unionAllowed = new Set([
      ...WHOLE_ANSWERS_ALLOWED_KEYS,
      ...PART_ANSWERS_ALLOWED_KEYS,
    ]);
    for (const ownKey of Object.keys(rawAnswers)) {
      if (!unionAllowed.has(ownKey)) {
        recordError(
          fieldErrors,
          ownKey,
          `错误：提交数据包含未允许的字段「${ownKey}」`,
        );
      }
    }
  }

  const errorKeys = Object.keys(fieldErrors);
  if (errorKeys.length > 0 || (!normalizedWholeAnswers && !normalizedPartAnswers)) {
    const firstKey = errorKeys[0];
    const primaryMsg =
      (firstKey ? fieldErrors[firstKey] : undefined) ?? '错误：表单数据校验未通过';
    if (errorKeys.length === 0) {
      fieldErrors._form = ensureIteiErrorPrefix(primaryMsg);
    }
    return {
      success: false,
      fieldErrors,
      message: ensureIteiErrorPrefix(primaryMsg),
    };
  }

  return {
    success: true,
    data: {
      answers: (normalizedWholeAnswers ?? normalizedPartAnswers)!,
      files: normalizedFiles,
      previousReceipt: null,
    },
  };
}
