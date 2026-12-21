import type { EnterpriseType } from '../schema-types';
import {
  HOSPITAL_SOURCE_EXCEL_HEADERS,
  PART_CATEGORIES,
  TECHNICAL_FIELD_DEFS,
  WHOLE_SUBFORM_CATEGORIES,
} from '../template';

export type BlankTemplateKind = 'whole' | 'whole-supporting' | 'part' | 'hospital';

export interface BlankTemplateSpec {
  kind: BlankTemplateKind;
  filename: string;
  title: string;
  href: string;
  downloadLabel: string;
}

export const ENTERPRISE_NEW_PRODUCT_NOTE =
  '说明：\n*1.新产品包括国内短板明显，亟需自主攻关的产品和前沿创新性产品或颠覆性产品。';

export const WHOLE_FORM_TITLE =
  '高端医疗装备新产品征集表（空白模板，供打印分发填写）';
export const WHOLE_SUPPORTING_FORM_TITLE =
  '高端医疗装备配套零部件征集表（空白模板，供打印分发填写）';
export const PART_FORM_TITLE =
  '高端医疗装备零部件产品征集表（空白模板，供打印分发填写）';
export const HOSPITAL_FORM_TITLE = '高端医疗装备需求调研表';

export const WHOLE_TABLE_HEADERS = [
  '序号',
  '产品名称',
  '产品类型',
  '所属环节',
  ...TECHNICAL_FIELD_DEFS.map((def) => def.excelHeader),
] as const;

export const PART_TABLE_HEADERS = [
  '序号',
  '产品名称',
  '所属环节',
  ...TECHNICAL_FIELD_DEFS.map((def) => def.excelHeader),
] as const;

export const HOSPITAL_TABLE_HEADERS = HOSPITAL_SOURCE_EXCEL_HEADERS;

export const WHOLE_COL_WEIGHTS = [4, 12, 10, 11, 12, 14, 18, 18, 16, 16, 14] as const;
export const PART_COL_WEIGHTS = [4, 12, 12, 12, 14, 18, 18, 16, 16, 14] as const;
export const HOSPITAL_COL_WEIGHTS = [4, 8, 8, 8, 8, 9, 14, 10, 10, 10, 12, 14, 9] as const;

export const BLANK_TEMPLATES: Record<BlankTemplateKind, BlankTemplateSpec> = {
  whole: {
    kind: 'whole',
    filename: '整机产品征集表.pdf',
    title: WHOLE_FORM_TITLE,
    href: '/templates/' + encodeURIComponent('整机产品征集表.pdf'),
    downloadLabel: '下载整机产品征集表',
  },
  'whole-supporting': {
    kind: 'whole-supporting',
    filename: '配套零部件征集表.pdf',
    title: WHOLE_SUPPORTING_FORM_TITLE,
    href: '/templates/' + encodeURIComponent('配套零部件征集表.pdf'),
    downloadLabel: '下载配套零部件征集表',
  },
  part: {
    kind: 'part',
    filename: '零部件产品征集表.pdf',
    title: PART_FORM_TITLE,
    href: '/templates/' + encodeURIComponent('零部件产品征集表.pdf'),
    downloadLabel: '下载零部件产品征集表',
  },
  hospital: {
    kind: 'hospital',
    filename: '高端医疗装备需求调研表.pdf',
    title: HOSPITAL_FORM_TITLE,
    href: '/templates/' + encodeURIComponent('高端医疗装备需求调研表.pdf'),
    downloadLabel: '下载高端医疗装备需求调研表',
  },
};

export function blankTemplatesForSide(
  side: EnterpriseType | '',
): BlankTemplateSpec[] {
  if (side === 'whole') {
    return [BLANK_TEMPLATES.whole, BLANK_TEMPLATES['whole-supporting']];
  }
  if (side === 'part') return [BLANK_TEMPLATES.part];
  if (side === 'hospital') return [BLANK_TEMPLATES.hospital];
  return [];
}

export { PART_CATEGORIES, WHOLE_SUBFORM_CATEGORIES };
