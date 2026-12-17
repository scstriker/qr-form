import type {
  EnterpriseType,
  FieldOption,
  FieldSchema,
  FormTemplate,
  MedicalCategory,
  MedicalSubmissionAnswers,
  ProductType,
  TechnicalFieldKey,
  TechnicalFields,
} from './schema-types';

/**
 * 【高端医疗装备产品征集 — 单一事实源字段字典与模板定义】
 */

export const MEDICAL_TEMPLATE_VERSION = 'medical-equip-v1' as const;

/** 单个 ZIP 证明材料最大上传字节数（50 MB 十进制） */
export const MAX_ZIP_UPLOAD_BYTES = 50_000_000 as const;

/** 项目总 R2 附件存储配额上限（5 GB 十进制） */
export const PROJECT_QUOTA_LIMIT_BYTES = 5_000_000_000 as const;

/** 提交 JSON 载荷最大字节数（256 KiB，容纳整机 + 多项中文多行配套部件） */
export const MAX_SUBMIT_PAYLOAD_BYTES = 262_144 as const;

/** 整机企业单次提交允许携带的配套子表单最大项数 */
export const MAX_SUBFORMS_COUNT = 30 as const;

/** 唯一证明材料压缩包字段 ID */
export const EVIDENCE_ZIP_FIELD_ID = 'evidenceZip' as const;

export const ENTERPRISE_TYPE_OPTIONS: readonly {
  value: EnterpriseType;
  label: string;
}[] = [
  { value: 'whole', label: '整机企业' },
  { value: 'part', label: '零部件企业' },
] as const;

export const PRODUCT_TYPE_OPTIONS: readonly {
  value: ProductType;
  label: string;
}[] = [
  { value: '短板产品', label: '短板产品' },
  { value: '创新产品', label: '创新产品' },
] as const;

/** 整机配套子表单所属环节顺序（严格按整机侧原表顺序） */
export const WHOLE_SUBFORM_CATEGORIES: readonly MedicalCategory[] = [
  '关键零部件',
  '关键材料',
  '关键元器件（芯片级别）',
  '关键试剂（必须是装备配套试剂）',
  '关键耗材（必须是装备配套耗材）',
] as const;

/** 独立零部件企业所属环节顺序（严格按部件侧顺序，调换第 2、3 项） */
export const PART_CATEGORIES: readonly MedicalCategory[] = [
  '关键零部件',
  '关键元器件（芯片级别）',
  '关键材料',
  '关键试剂（必须是装备配套试剂）',
  '关键耗材（必须是装备配套耗材）',
] as const;

export interface TechnicalFieldDef {
  key: TechnicalFieldKey;
  label: string;
  required: boolean;
  maxLength: number;
  requirementNote?: string;
  /** 严格对应原 Excel 征集表第 2 行逐字表头原文 */
  excelHeader: string;
}

/**
 * 7 项核心技术指标字段字典（供前端渲染、同构 Zod 校验、后台详情抽屉与 Excel 导出统一读取）
 */
export const TECHNICAL_FIELD_DEFS: readonly TechnicalFieldDef[] = [
  {
    key: 'techItem',
    label: '主要产品/技术',
    required: true,
    maxLength: 300,
    excelHeader: '主要产品/技术',
  },
  {
    key: 'indicator',
    label: '指标名称',
    required: true,
    maxLength: 4000,
    requirementNote: '参数须为核心技术指标，可分行填写',
    excelHeader: '指标名称\n（参数必须是核心技术指标）',
  },
  {
    key: 'intl',
    label: '国际当前先进指标水平',
    required: true,
    maxLength: 4000,
    requirementNote: '须写明国家、机构、企业产品及型号，且须为已备案的企业产品',
    excelHeader:
      '国际当前\n先进指标水平\n（国家+机构，产品）\n必须是企业的产品，有型号，已备案',
  },
  {
    key: 'domestic',
    label: '国内当前指标水平',
    required: true,
    maxLength: 4000,
    requirementNote: '写明机构及产品或样机，国内暂无时请如实说明',
    excelHeader: '国内当前指标水平\n（机构，产品/样机）',
  },
  {
    key: 'goal2030',
    label: '阶段性目标（2030）',
    required: true,
    maxLength: 4000,
    requirementNote: '与指标名称逐项对应',
    excelHeader: '阶段性目标（2030）',
  },
  {
    key: 'goal2035',
    label: '最终目标（2035）',
    required: true,
    maxLength: 4000,
    requirementNote: '与指标名称逐项对应',
    excelHeader: '最终目标（2035）',
  },
  {
    key: 'evidence',
    label: '证明材料',
    required: false,
    maxLength: 4000,
    requirementNote: '选填链接或文字说明',
    excelHeader: '证明材料\n（链接，截图）',
  },
] as const;

export interface FillGuideExampleBlock {
  title: string;
  categoryLabel: string;
  fields: TechnicalFields;
}

export interface FillGuideBranchSpec {
  heading: string;
  disclaimer: string;
  scopeNote: string;
  productNameExample: string;
  productTypeExample?: string;
  supportingMachineExample?: string;
  primaryExample: FillGuideExampleBlock;
  subformExamples?: FillGuideExampleBlock[];
}

/**
 * 整机侧与部件侧按需展开的“填写说明”格式参考示例（源自原表样例，明确标注仅供格式参考）
 */
export const FILL_GUIDE_EXAMPLES: {
  readonly whole: FillGuideBranchSpec;
  readonly part: FillGuideBranchSpec;
} = {
  whole: {
    heading: '整机企业填写格式参考（仅供格式参考）',
    disclaimer: '以下示例内容整理自公开资料，具体数值不一定准确，仅供填报格式参考。',
    scopeNote:
      '新产品包括国内短板明显、亟需自主攻关的产品，以及前沿创新性产品或颠覆性产品。',
    productNameExample: '血管造影X射线机',
    productTypeExample: '短板产品（或创新产品）',
    primaryExample: {
      title: '整机主产品示例',
      categoryLabel: '整机',
      fields: {
        techItem: '双C形臂血管造影X射线机',
        indicator: '空间分辨率\n动态范围\n图像采集速率',
        intl: '德国西门子ARTIS icono biplane产品：\n空间分辨率5lp/mm\n动态范围16bit\n图像采集速率30fps',
        domestic:
          '国内暂无双C DSA产品和样机。\n联影单C形臂DSA产品uAngio 960：\n空间分辨率3.25lp/mm\n动态范围16bit\n图像采集速率30fps',
        goal2030: '空间分辨率XXX\n动态范围XXX\n图像采集速率XXX',
        goal2035: '空间分辨率XXX\n动态范围XXX\n图像采集速率XXX',
        evidence: '选填公开备案链接或随下方压缩包一并提交证明截图',
      },
    },
    subformExamples: [
      {
        title: '配套项示例 1',
        categoryLabel: '关键零部件',
        fields: {
          techItem: 'DSA数字平板探测器',
          indicator: '有效采集面积\n最大帧速率\n像素尺寸',
          intl: '美国varex 产品PaxScan 3030X：\n有效采集面积≥298mm×298mm；\n最大帧速率≥15fps；\n像素尺寸≤194μm',
          domestic:
            '奕瑞科技Pluto 0909X\n有效采集面积≥300mm×400mm；\n最大帧速率≥60fps；\n像素尺寸≤ 150 μm',
          goal2030: '有效采集面积XXX\n最大帧速率XXX\n像素尺寸XXX',
          goal2035: '有效采集面积XXX\n最大帧速率XXX\n像素尺寸XXX',
          evidence: '',
        },
      },
      {
        title: '配套项示例 2',
        categoryLabel: '关键元器件（芯片级别）',
        fields: {
          techItem: '模拟前端AFE（DSA用SIC芯片）',
          indicator: '模拟通道数量\n功耗\n模数转换位数\n积分非线性\n噪声水平\n扫描时间',
          intl: '美国TI德州仪器、美国ADI亚德诺已备案产品型号及对应核心指标',
          domestic: '国内对标机构及现有产品/样机指标说明',
          goal2030:
            '模拟通道数量XXX\n功耗XXX\n模数转换位数XXX\n积分非线性XXX\n噪声水平XXX\n扫描时间XXX',
          goal2035:
            '模拟通道数量XXX\n功耗XXX\n模数转换位数XXX\n积分非线性XXX\n噪声水平XXX\n扫描时间XXX',
          evidence: '',
        },
      },
    ],
  },
  part: {
    heading: '零部件企业填写格式参考（仅供格式参考）',
    disclaimer: '以下示例内容整理自公开资料，具体数值不一定准确，仅供填报格式参考。',
    scopeNote:
      '新产品包括国内短板明显、亟需自主攻关的产品，以及前沿创新性产品或颠覆性产品。',
    productNameExample: 'DSA数字平板探测器',
    supportingMachineExample: '双C形臂血管造影X射线机（DSA）',
    primaryExample: {
      title: '独立部件/材料/元器件示例',
      categoryLabel: '关键零部件',
      fields: {
        techItem: 'DSA数字平板探测器',
        indicator: '有效采集面积\n最大帧速率\n像素尺寸',
        intl: '美国varex 产品PaxScan 3030X：\n有效采集面积≥298mm×298mm；\n最大帧速率≥15fps；\n像素尺寸≤194μm',
        domestic:
          '奕瑞科技Pluto 0909X\n有效采集面积≥300mm×400mm；\n最大帧速率≥60fps；\n像素尺寸≤ 150 μm',
        goal2030: '有效采集面积XXX\n最大帧速率XXX\n像素尺寸XXX',
        goal2035: '有效采集面积XXX\n最大帧速率XXX\n像素尺寸XXX',
        evidence: '选填产品注册证/备案链接或随压缩包上传检验截图',
      },
    },
  },
} as const;

const ENTERPRISE_TYPE_FIELD_OPTIONS: FieldOption[] = ENTERPRISE_TYPE_OPTIONS.map((item) => ({
  label: item.label,
  value: item.value,
}));

const PRODUCT_TYPE_FIELD_OPTIONS: FieldOption[] = PRODUCT_TYPE_OPTIONS.map((item) => ({
  label: item.label,
  value: item.value,
}));

const MEDICAL_CATEGORY_FIELD_OPTIONS: FieldOption[] = WHOLE_SUBFORM_CATEGORIES.map((cat) => ({
  label: cat,
  value: cat,
}));

export const FORM_TEMPLATE: FormTemplate = {
  templateId: 'itei-medical-equip-2026-v1',
  version: '2026.12-medequip-v1',
  defaultSlug: 'instrument-survey-2026',
  title: '高端医疗装备产品征集',
  subtitle: '',
  fields: [
    {
      id: 'enterprise',
      label: '企业名称',
      section: '填报单位登记',
      type: 'text',
      required: true,
      maxLength: 80,
      placeholder: '请输入企业法定全称',
      excelColumn: '企业名称',
      isPrimaryLabel: true,
    },
    {
      id: 'enterpriseType',
      label: '企业类型',
      section: '填报单位登记',
      type: 'radio',
      required: true,
      options: ENTERPRISE_TYPE_FIELD_OPTIONS,
      excelColumn: '企业类型',
    },
    {
      id: 'contactName',
      label: '联系人姓名',
      section: '填报单位登记',
      type: 'text',
      required: true,
      maxLength: 30,
      placeholder: '请输入填报联系人姓名',
      excelColumn: '联系人姓名',
    },
    {
      id: 'phone',
      label: '联系电话',
      section: '填报单位登记',
      type: 'text',
      required: true,
      maxLength: 11,
      placeholder: '请输入 11 位手机号码',
      excelColumn: '联系电话',
    },
    {
      id: 'productName',
      label: '产品名称',
      section: '产品及技术指标',
      type: 'text',
      required: true,
      maxLength: 200,
      placeholder: '请输入征集产品名称',
      excelColumn: '产品名称',
    },
    {
      id: 'productType',
      label: '产品类型',
      section: '产品及技术指标',
      type: 'radio',
      required: false,
      options: PRODUCT_TYPE_FIELD_OPTIONS,
      excelColumn: '产品类型',
    },
    {
      id: 'category',
      label: '所属环节',
      section: '产品及技术指标',
      type: 'select',
      required: false,
      options: MEDICAL_CATEGORY_FIELD_OPTIONS,
      excelColumn: '所属环节',
    },
    {
      id: 'supportingMachine',
      label: '配套整机产品',
      section: '产品及技术指标',
      type: 'textarea',
      required: false,
      maxLength: 300,
      placeholder: '请输入该部件配套的整机装备名称',
      excelColumn: '配套整机产品',
    },
    {
      id: EVIDENCE_ZIP_FIELD_ID,
      label: '证明材料压缩包',
      section: '证明材料附件',
      type: 'file',
      required: false,
      accept: ['zip'],
      maxCount: 1,
      maxSizeMB: 50,
      helpText: '选填，支持上传 1 个 .zip 压缩包（最大 50 MB）。',
      excelColumn: '证明材料压缩包',
    },
  ],
};

const WHOLE_CATEGORY_SET: ReadonlySet<string> = new Set(WHOLE_SUBFORM_CATEGORIES);
const PART_CATEGORY_SET: ReadonlySet<string> = new Set(PART_CATEGORIES);
const PRODUCT_TYPE_SET: ReadonlySet<string> = new Set(
  PRODUCT_TYPE_OPTIONS.map((opt) => opt.value),
);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function hasTechnicalFieldsShape(val: unknown): val is TechnicalFields {
  if (!isPlainObject(val)) {
    return false;
  }
  for (const def of TECHNICAL_FIELD_DEFS) {
    if (typeof val[def.key] !== 'string') {
      return false;
    }
  }
  return true;
}

/**
 * 运行时类型守卫：用于管理后台、详情抽屉与 Excel 导出区分历史扁平演示数据与高端医疗装备正式征集数据。
 */
export function isMedicalSubmissionAnswers(
  val: unknown,
): val is MedicalSubmissionAnswers {
  if (!isPlainObject(val)) {
    return false;
  }

  if (
    val.templateVersion !== undefined &&
    val.templateVersion !== MEDICAL_TEMPLATE_VERSION
  ) {
    return false;
  }

  if (
    typeof val.enterprise !== 'string' ||
    typeof val.contactName !== 'string' ||
    typeof val.phone !== 'string' ||
    typeof val.productName !== 'string'
  ) {
    return false;
  }

  if (val.enterpriseType === 'whole') {
    if (typeof val.productType !== 'string' || !PRODUCT_TYPE_SET.has(val.productType)) {
      return false;
    }
    if (!hasTechnicalFieldsShape(val.whole)) {
      return false;
    }
    if (!Array.isArray(val.subforms)) {
      return false;
    }
    return val.subforms.every(
      (item) =>
        isPlainObject(item) &&
        typeof item.category === 'string' &&
        WHOLE_CATEGORY_SET.has(item.category) &&
        hasTechnicalFieldsShape(item),
    );
  }

  if (val.enterpriseType === 'part') {
    if (typeof val.category !== 'string' || !PART_CATEGORY_SET.has(val.category)) {
      return false;
    }
    if (typeof val.supportingMachine !== 'string') {
      return false;
    }
    return hasTechnicalFieldsShape(val.part);
  }

  return false;
}

export function getPrimaryLabelField(template: FormTemplate): FieldSchema | undefined {
  return template.fields.find((field) => field.isPrimaryLabel === true);
}

export function extractPrimaryLabel(
  template: FormTemplate,
  answers: Record<string, unknown>,
): string {
  const candidateField =
    getPrimaryLabelField(template) ?? template.fields.find((field) => field.type === 'text');

  const candidateKeys = [
    ...(candidateField ? [candidateField.id] : []),
    'enterprise',
    'companyName',
  ];

  for (const key of candidateKeys) {
    const rawValue = answers[key];
    if (typeof rawValue === 'string') {
      const cleaned = rawValue.replace(/[\r\n\t]+/g, ' ').trim();
      if (cleaned.length > 0) {
        return cleaned;
      }
    } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      return String(rawValue);
    } else if (Array.isArray(rawValue)) {
      const parts = rawValue
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.replace(/[\r\n\t]+/g, ' ').trim())
        .filter((item) => item.length > 0);
      if (parts.length > 0) {
        return parts.join('、');
      }
    }
  }

  return '未填写';
}
