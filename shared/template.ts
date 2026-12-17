import type { FieldSchema, FormTemplate } from './schema-types';

/**
 * 【唯一表单模板固化槽位 — Single Source of Truth】
 *
 * 正式业务表替换说明：
 * 1. 收到正式征集表后，仅需替换本文件中的 `FORM_TEMPLATE`（建议同步更新 `templateId` 与 `defaultSlug`）；
 * 2. 填报端表单渲染、前后端同构 Zod 校验、管理后台扁平汇总大表列头、双 Sheet Excel 导出列头及附件 ZIP 重命名全部自动同步，业务层零硬编码字段名；
 * 3. 请将代表填报主体名称的字段（如“企业全称”）设为 `isPrimaryLabel: true`。
 */
export const FORM_TEMPLATE: FormTemplate = {
  templateId: 'itei-instrument-survey-v2-1-demo',
  defaultSlug: 'instrument-survey-2026',
  title: '仪器仪表及智能检测装备企业产品信息征集表',
  subtitle: '请依据营业执照、经审计财务数据及有效检测报告据实填报。',
  fields: [
    {
      id: 'companyName',
      label: '企业全称',
      section: '企业主体信息',
      type: 'text',
      required: true,
      maxLength: 120,
      placeholder: '与营业执照登记名称一致',
      excelColumn: '企业全称',
      isPrimaryLabel: true,
    },
    {
      id: 'creditCode',
      label: '统一社会信用代码',
      section: '企业主体信息',
      type: 'text',
      required: true,
      maxLength: 18,
      placeholder: '18 位数字或大写字母',
      excelColumn: '统一社会信用代码',
    },
    {
      id: 'enterpriseScale',
      label: '企业规模划型',
      section: '企业主体信息',
      type: 'radio',
      required: true,
      helpText: '按工信部联企业〔2011〕300 号工业企业标准划型。',
      options: [
        { label: '大型企业', value: '大型企业' },
        { label: '中型企业', value: '中型企业' },
        { label: '小型企业', value: '小型企业' },
        { label: '微型企业', value: '微型企业' },
      ],
      excelColumn: '企业规模划型',
    },
    {
      id: 'establishedDate',
      label: '成立日期',
      section: '企业主体信息',
      type: 'date',
      required: true,
      placeholder: 'YYYY-MM-DD',
      excelColumn: '成立日期',
    },
    {
      id: 'productCategory',
      label: '主营产品类别',
      section: '产品与经营指标',
      type: 'select',
      required: true,
      placeholder: '请选择主营类别',
      options: [
        { label: '工业自动化仪表', value: '工业自动化仪表' },
        { label: '科学测试分析仪器', value: '科学测试分析仪器' },
        { label: '传感器与敏感元件', value: '传感器与敏感元件' },
        { label: '智能检测装备', value: '智能检测装备' },
        { label: '计量标准器具', value: '计量标准器具' },
      ],
      excelColumn: '主营产品类别',
    },
    {
      id: 'applicationDomains',
      label: '主要应用领域',
      section: '产品与经营指标',
      type: 'checkbox',
      required: true,
      options: [
        { label: '智能制造', value: '智能制造' },
        { label: '新能源与电力', value: '新能源与电力' },
        { label: '生物医药与医疗器械', value: '生物医药与医疗器械' },
        { label: '半导体与电子信息', value: '半导体与电子信息' },
        { label: '航空航天与轨道交通', value: '航空航天与轨道交通' },
      ],
      excelColumn: '主要应用领域',
    },
    {
      id: 'annualRevenueWan',
      label: '上年度主营业务收入',
      section: '产品与经营指标',
      type: 'number',
      required: true,
      min: 0,
      max: 10000000,
      precision: 2,
      unit: '万元',
      placeholder: '最多保留 2 位小数',
      excelColumn: '上年度主营业务收入（万元）',
    },
    {
      id: 'batchCapacityUnits',
      label: '年产能力',
      section: '产品与经营指标',
      type: 'number',
      required: false,
      min: 0,
      max: 100000000,
      precision: 0,
      unit: '台/套',
      placeholder: '选填，非负整数',
      excelColumn: '年产能力（台/套）',
    },
    {
      id: 'coreSpecSummary',
      label: '核心技术指标与应用说明',
      section: '产品与经营指标',
      type: 'textarea',
      required: true,
      maxLength: 2000,
      placeholder: '测量范围、准确度等级或不确定度、执行标准编号及典型应用情况（2000 字以内）',
      excelColumn: '核心技术指标与应用说明',
    },
    {
      id: 'qualificationFiles',
      label: '营业执照或检测报告附件',
      section: '资质与证明附件',
      type: 'file',
      required: true,
      accept: ['image', 'pdf'],
      maxCount: 3,
      maxSizeMB: 20,
      helpText: '支持 JPG、PNG、WebP 图片或 PDF 文档，最多 3 份，单份不超过 20 MB。',
      excelColumn: '营业执照或检测报告附件',
    },
  ],
};

export function getPrimaryLabelField(template: FormTemplate): FieldSchema | undefined {
  return template.fields.find((field) => field.isPrimaryLabel === true);
}

export function extractPrimaryLabel(
  template: FormTemplate,
  answers: Record<string, unknown>,
): string {
  const candidateField =
    getPrimaryLabelField(template) ?? template.fields.find((field) => field.type === 'text');

  if (!candidateField) {
    return '未填写';
  }

  const rawValue = answers[candidateField.id];
  if (typeof rawValue === 'string') {
    const cleaned = rawValue.replace(/[\r\n\t]+/g, ' ').trim();
    return cleaned.length > 0 ? cleaned : '未填写';
  }

  if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    return String(rawValue);
  }

  if (Array.isArray(rawValue)) {
    const parts = rawValue
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.replace(/[\r\n\t]+/g, ' ').trim())
      .filter((item) => item.length > 0);
    return parts.length > 0 ? parts.join('、') : '未填写';
  }

  return '未填写';
}
