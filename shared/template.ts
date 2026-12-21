import type {
  EnterpriseType,
  FieldOption,
  FieldSchema,
  FormTemplate,
  HospitalDemandFieldKey,
  HospitalDemandItem,
  HospitalEquipmentOrigin,
  HospitalTrialWillingness,
  MedicalCategory,
  MedicalSubmissionAnswers,
  ProductType,
  TechnicalFieldKey,
  TechnicalFields,
} from './schema-types';

/**
 * 【高端医疗装备征集与需求调研 — 单一事实源字段字典与模板定义】
 * 统一承载：
 * 1. 企业侧产品征集（整机企业 `whole` / 零部件企业 `part`）
 * 2. 医院侧需求调研（医疗机构 `hospital`，严格对应《高端医疗装备需求调研表.xlsx》13 列原文）
 */

export const MEDICAL_TEMPLATE_VERSION = 'medical-equip-v1' as const;

/** 单个 ZIP 证明材料最大上传字节数（10 MB 十进制，仅约束新上传） */
export const MAX_ZIP_UPLOAD_BYTES = 10_000_000 as const;

/** 项目总 R2 附件存储配额上限（5 GB 十进制） */
export const PROJECT_QUOTA_LIMIT_BYTES = 5_000_000_000 as const;

/** 提交 JSON 载荷最大字节数（256 KiB，容纳整机 + 多项配套部件或医院多项攻关装备） */
export const MAX_SUBMIT_PAYLOAD_BYTES = 262_144 as const;

/** 整机企业单次提交允许携带的配套子表单最大项数 */
export const MAX_SUBFORMS_COUNT = 30 as const;

/** 医院侧单次提交允许填报的攻关装备需求最大项数 */
export const MAX_HOSPITAL_DEMANDS_COUNT = 20 as const;

/** 唯一证明材料压缩包字段 ID */
export const EVIDENCE_ZIP_FIELD_ID = 'evidenceZip' as const;

export interface RespondentChannelOption {
  value: EnterpriseType;
  track: 'enterprise' | 'hospital';
  trackLabel: string;
  label: string;
  description: string;
}

export const RESPONDENT_CHANNEL_OPTIONS: readonly RespondentChannelOption[] = [
  {
    value: 'whole',
    track: 'enterprise',
    trackLabel: '企业侧 · 高端医疗装备产品征集',
    label: '整机企业',
    description: '填报整机主产品及配套关键部件核心技术指标与攻关目标',
  },
  {
    value: 'part',
    track: 'enterprise',
    trackLabel: '企业侧 · 高端医疗装备产品征集',
    label: '零部件企业',
    description: '填报关键零部件、元器件、材料、配套试剂及耗材技术指标',
  },
  {
    value: 'hospital',
    track: 'hospital',
    trackLabel: '医院侧 · 高端医疗装备需求调研',
    label: '医疗机构',
    description: '临床科室专家填报需攻关装备、现用装备短板问题及临床试用意愿',
  },
] as const;

export const ENTERPRISE_TYPE_OPTIONS: readonly {
  value: EnterpriseType;
  label: string;
}[] = RESPONDENT_CHANNEL_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}));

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

export const HOSPITAL_EQUIPMENT_ORIGIN_OPTIONS: readonly {
  value: HospitalEquipmentOrigin;
  label: string;
}[] = [
  { value: '进口', label: '进口' },
  { value: '国产', label: '国产' },
  { value: '进口与国产兼有', label: '进口与国产兼有' },
  { value: '暂未配置', label: '暂未配置' },
] as const;

export const HOSPITAL_TRIAL_WILLINGNESS_OPTIONS: readonly {
  value: HospitalTrialWillingness;
  label: string;
}[] = [
  { value: '愿意', label: '愿意' },
  { value: '视情况而定', label: '视情况而定' },
  { value: '不愿意', label: '不愿意' },
] as const;

/**
 * 《高端医疗装备需求调研表.xlsx》Sheet1 第 1 行 A1:M1 全部 13 列逐字原始表头
 */
export const HOSPITAL_SOURCE_EXCEL_HEADERS = [
  '序号',
  '所在单位',
  '临床科室',
  '专家姓名',
  '职务职称',
  '联系电话',
  '您认为哪些高端医疗装备还需要攻关（一个装备按照一行填写）',
  '解决何种重大疾病？',
  '您当前使用的装备是进口还是国产',
  '品牌及装机年份',
  '该装备存在哪些问题',
  '对未来攻关的高端医疗装备具体功能和性能要求',
  '装备攻关后是否愿意在临床上试用及推广',
] as const;

export interface TechnicalFieldDef {
  key: TechnicalFieldKey;
  label: string;
  /** 表单标题同行轻量修饰语（不影响校验错误名、核对表头与导出表头） */
  uiLabelSuffix?: string;
  /** 框内高对比度格式范例提示 */
  placeholder?: string;
  required: boolean;
  maxLength: number;
  /** 仅用于不可随打字消失的硬性合规约束（全表仅保留国际先进指标 1 处） */
  requirementNote?: string;
  /** 严格对应原 Excel 征集表第 2 行逐字表头原文 */
  excelHeader: string;
}

/**
 * 企业侧 7 项核心技术指标字段字典（供前端渲染、同构 Zod 校验、后台详情抽屉与 Excel 导出统一读取）
 */
export const TECHNICAL_FIELD_DEFS: readonly TechnicalFieldDef[] = [
  {
    key: 'techItem',
    label: '主要产品/技术',
    placeholder: '例：双C形臂血管造影X射线机',
    required: true,
    maxLength: 300,
    excelHeader: '主要产品/技术',
  },
  {
    key: 'indicator',
    label: '指标名称',
    uiLabelSuffix: '（核心技术参数，可分行）',
    placeholder: '每行填写一项核心参数，例：\n空间分辨率\n动态范围\n图像采集速率',
    required: true,
    maxLength: 4000,
    excelHeader: '指标名称\n（参数必须是核心技术指标）',
  },
  {
    key: 'intl',
    label: '国际当前先进指标水平',
    placeholder:
      '例：德国西门子 ARTIS icono biplane：\n空间分辨率 5lp/mm\n动态范围 16bit\n图像采集速率 30fps',
    required: true,
    maxLength: 4000,
    requirementNote: '须写明国家、企业名称、产品型号（须为已备案产品）',
    excelHeader:
      '国际当前\n先进指标水平\n（国家+机构，产品）\n必须是企业的产品，有型号，已备案',
  },
  {
    key: 'domestic',
    label: '国内当前指标水平',
    placeholder: '写明国内机构及产品/样机指标；国内暂无产品或样机时请如实注明',
    required: true,
    maxLength: 4000,
    excelHeader: '国内当前指标水平\n（机构，产品/样机）',
  },
  {
    key: 'goal2030',
    label: '阶段性目标（2030）',
    placeholder: '与指标名称逐项对应，例：\n空间分辨率 ≥ 4.8lp/mm\n动态范围 ≥ 16bit',
    required: true,
    maxLength: 4000,
    excelHeader: '阶段性目标（2030）',
  },
  {
    key: 'goal2035',
    label: '最终目标（2035）',
    placeholder: '与指标名称逐项对应，例：\n空间分辨率 ≥ 5.5lp/mm\n动态范围 ≥ 16bit',
    required: true,
    maxLength: 4000,
    excelHeader: '最终目标（2035）',
  },
  {
    key: 'evidence',
    label: '证明材料',
    uiLabelSuffix: '（选填）',
    placeholder: '选填公开备案链接、注册证号或文字说明',
    required: false,
    maxLength: 4000,
    excelHeader: '证明材料\n（链接，截图）',
  },
] as const;

export interface HospitalDemandFieldDef {
  key: HospitalDemandFieldKey;
  label: string;
  control: 'text' | 'textarea' | 'radio';
  maxLength: number;
  placeholder?: string;
  requirementNote?: string;
  /** 当 currentOrigin === '暂未配置' 时是否允许留空 */
  optionalWhenNotEquipped?: boolean;
  /** 严格对应《高端医疗装备需求调研表.xlsx》G1:M1 逐字表头原文 */
  excelHeader: string;
}

/**
 * 医院侧 7 项临床装备攻关需求字段字典（严格保留《高端医疗装备需求调研表.xlsx》G1:M1 原文标题）
 */
export const HOSPITAL_DEMAND_FIELD_DEFS: readonly HospitalDemandFieldDef[] = [
  {
    key: 'equipmentName',
    label: '您认为哪些高端医疗装备还需要攻关',
    control: 'text',
    maxLength: 200,
    placeholder: '请输入需攻关的高端医疗装备名称（每项填写一个装备，多项可点击下方添加）',
    excelHeader: '您认为哪些高端医疗装备还需要攻关（一个装备按照一行填写）',
  },
  {
    key: 'targetDisease',
    label: '解决何种重大疾病？',
    control: 'textarea',
    maxLength: 2000,
    placeholder: '请说明该装备主要面向的重大疾病诊疗、筛查或监护场景',
    excelHeader: '解决何种重大疾病？',
  },
  {
    key: 'currentOrigin',
    label: '您当前使用的装备是进口还是国产',
    control: 'radio',
    maxLength: 40,
    excelHeader: '您当前使用的装备是进口还是国产',
  },
  {
    key: 'brandAndYear',
    label: '品牌及装机年份',
    control: 'text',
    maxLength: 300,
    placeholder: '例：西门子 2019年、联影 2023年',
    optionalWhenNotEquipped: true,
    excelHeader: '品牌及装机年份',
  },
  {
    key: 'existingProblems',
    label: '该装备存在哪些问题',
    control: 'textarea',
    maxLength: 4000,
    placeholder: '例：临床性能瓶颈、核心部件维保受限、软件开放性或使用成本等问题',
    optionalWhenNotEquipped: true,
    excelHeader: '该装备存在哪些问题',
  },
  {
    key: 'futureRequirements',
    label: '对未来攻关的高端医疗装备具体功能和性能要求',
    control: 'textarea',
    maxLength: 4000,
    placeholder: '请填写期望的临床功能、关键技术指标、智能化水平或易用性要求',
    excelHeader: '对未来攻关的高端医疗装备具体功能和性能要求',
  },
  {
    key: 'willingToTrial',
    label: '装备攻关后是否愿意在临床上试用及推广',
    control: 'radio',
    maxLength: 40,
    excelHeader: '装备攻关后是否愿意在临床上试用及推广',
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
  evidenceZipExample?: string;
  primaryExample: FillGuideExampleBlock;
  subformExamples?: FillGuideExampleBlock[];
}

export interface HospitalFillGuideSpec {
  heading: string;
  disclaimer: string;
  scopeNote: string;
  expertMetaExample: {
    hospitalName: string;
    department: string;
    title: string;
  };
  demandExample: HospitalDemandItem;
}

/**
 * 整机侧、部件侧与医院侧常驻对照“填写参考示例”
 */
export const FILL_GUIDE_EXAMPLES: {
  readonly whole: FillGuideBranchSpec;
  readonly part: FillGuideBranchSpec;
  readonly hospital: HospitalFillGuideSpec;
} = {
  whole: {
    heading: '整机企业填写参考示例',
    disclaimer: '以下为格式示意（仅供填报格式参考），请结合实际数据填写。',
    scopeNote:
      '新产品包括国内短板明显、亟需自主攻关的产品，以及前沿创新性产品或颠覆性产品。',
    productNameExample: '血管造影X射线机',
    productTypeExample: '短板产品（或创新产品）',
    evidenceZipExample:
      '可将整机及配套部件的备案截图、检测报告、彩页等打包为 1 个 .zip 文件（最大 10 MB）选填上传',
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
          evidence:
            '选填公开备案链接、产品注册证/检测报告编号或随下方压缩包一并提交证明截图',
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
          evidence:
            '选填芯片数据手册公开链接、第三方检测报告编号或随下方压缩包一并提交证明截图',
        },
      },
    ],
  },
  part: {
    heading: '零部件企业填写参考示例',
    disclaimer: '以下为格式示意（仅供填报格式参考），请结合实际数据填写。',
    scopeNote:
      '新产品包括国内短板明显、亟需自主攻关的产品，以及前沿创新性产品或颠覆性产品。',
    productNameExample: 'DSA数字平板探测器',
    supportingMachineExample: '双C形臂血管造影X射线机（DSA）',
    evidenceZipExample:
      '可将产品备案截图、第三方检测报告、彩页等打包为 1 个 .zip 文件（最大 10 MB）选填上传',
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
  hospital: {
    heading: '医疗机构临床需求填写参考示例',
    disclaimer: '以下为格式示意（仅供填报格式参考），请结合实际数据填写。',
    scopeNote:
      '每一个装备需求独立成项，导出汇总表时将自动按“一个装备一行”展开；若有多项装备需要攻关，可点击“添加攻关装备”一次提交多项。',
    expertMetaExample: {
      hospitalName: 'XX大学附属第一医院',
      department: '介入血管外科 / 放射科',
      title: '科主任 / 主任医师',
    },
    demandExample: {
      equipmentName: '双C形臂血管造影X射线机（神经与外周复合介入DSA）',
      targetDisease: '急性缺血性脑卒中取栓、复杂颅内动脉瘤及主动脉夹层微创介入治疗',
      currentOrigin: '进口',
      brandAndYear: '西门子 2019年',
      existingProblems:
        '长时间复合手术球管热容量受限，低剂量模式下微细穿支血管显影信噪比不足，球管与探测器维保周期长、备件费用高。',
      futureRequirements:
        '双平面同步高帧率低剂量采集，微血管亚毫米级空间分辨与锥形束CT快速三维重建，具备术中多模态影像配准与国产高寿命球管保障。',
      willingToTrial: '愿意',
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
  title: '高端医疗装备征集与需求调研',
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
      label: '填报主体',
      section: '填报单位登记',
      type: 'radio',
      required: true,
      options: ENTERPRISE_TYPE_FIELD_OPTIONS,
      excelColumn: '填报主体',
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
      maxLength: 24,
      placeholder: '请输入手机号码或联系电话',
      excelColumn: '联系电话',
    },
    {
      id: 'productName',
      label: '产品名称',
      section: '产品及技术指标',
      type: 'text',
      required: false,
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
      type: 'radio',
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
      placeholder: '例：双C形臂血管造影X射线机、256排螺旋CT（可填写整机名称、型号或整机企业）',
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
      maxSizeMB: 10,
      helpText: '选填，限 1 个 .zip 文件，最大 10 MB',
      excelColumn: '证明材料压缩包',
    },
  ],
};

const WHOLE_CATEGORY_SET: ReadonlySet<string> = new Set(WHOLE_SUBFORM_CATEGORIES);
const PART_CATEGORY_SET: ReadonlySet<string> = new Set(PART_CATEGORIES);
const PRODUCT_TYPE_SET: ReadonlySet<string> = new Set(
  PRODUCT_TYPE_OPTIONS.map((opt) => opt.value),
);
const HOSPITAL_ORIGIN_SET: ReadonlySet<string> = new Set(
  HOSPITAL_EQUIPMENT_ORIGIN_OPTIONS.map((opt) => opt.value),
);
const HOSPITAL_TRIAL_SET: ReadonlySet<string> = new Set(
  HOSPITAL_TRIAL_WILLINGNESS_OPTIONS.map((opt) => opt.value),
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

function hasHospitalDemandShape(val: unknown): val is HospitalDemandItem {
  if (!isPlainObject(val)) {
    return false;
  }
  return (
    typeof val.equipmentName === 'string' &&
    typeof val.targetDisease === 'string' &&
    typeof val.currentOrigin === 'string' &&
    HOSPITAL_ORIGIN_SET.has(val.currentOrigin) &&
    typeof val.brandAndYear === 'string' &&
    typeof val.existingProblems === 'string' &&
    typeof val.futureRequirements === 'string' &&
    typeof val.willingToTrial === 'string' &&
    HOSPITAL_TRIAL_SET.has(val.willingToTrial)
  );
}

/**
 * 运行时类型守卫：用于管理后台、详情抽屉与 Excel 导出区分历史扁平演示数据与正式数据（整机企业 / 零部件企业 / 医疗机构）。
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

  if (val.enterpriseType === 'hospital') {
    if (
      typeof val.hospitalName !== 'string' ||
      typeof val.department !== 'string' ||
      typeof val.expertName !== 'string' ||
      typeof val.title !== 'string' ||
      typeof val.phone !== 'string' ||
      !Array.isArray(val.demands) ||
      val.demands.length === 0
    ) {
      return false;
    }
    return val.demands.every(hasHospitalDemandShape);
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
    'hospitalName',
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
