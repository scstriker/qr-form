/**
 * ITEIForm v2.1 — 前后端共享核心 Schema 与 API DTO 类型契约
 */

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'date'
  | 'file';

export interface FieldOption {
  label: string;
  value: string;
}

export interface FieldSchema {
  /** 稳定字段英文标识键，如 "companyName" */
  id: string;
  /** 表单题目标题 */
  label: string;
  /** 所属分节标题（可选，不使用装饰性编号） */
  section?: string;
  /** 字段控件题型 */
  type: FieldType;
  /** 是否必填（默认 false） */
  required?: boolean;
  /** 输入框占位提示语 */
  placeholder?: string;
  /** 必要的操作或口径说明文案 */
  helpText?: string;
  /** 数值字段单位后缀展示，如 "万元"、"台/套" */
  unit?: string;
  /** 数值最小值（含） */
  min?: number;
  /** 数值最大值（含） */
  max?: number;
  /** 数值最多允许小数位数（0 表示整数） */
  precision?: number;
  /** 文本最大字符长度（text 默认 200，textarea 默认 2000，硬上限 32000） */
  maxLength?: number;
  /** 单选 / 多选 / 下拉选项列表 */
  options?: FieldOption[];
  /** 附件允许的文件类别 */
  accept?: ('image' | 'pdf')[];
  /** 单字段允许上传的最大附件数（默认 1，硬上限 5） */
  maxCount?: number;
  /** 单附件最大体积（单位 MB，默认 20，即 20,000,000 Bytes） */
  maxSizeMB?: number;
  /** 管理端在线汇总表与导出 Excel 的列标题 */
  excelColumn: string;
  /** 是否为主标识列（如企业全称），用于打包附件自动命名与附件索引表 */
  isPrimaryLabel?: boolean;
}

export interface FormTemplate {
  templateId: string;
  defaultSlug: string;
  title: string;
  subtitle: string;
  fields: FieldSchema[];
}

export interface PublicFormStatusResponse {
  slug: string;
  title: string;
  subtitle: string;
  notice: string;
  isOpen: boolean;
  closesAt: number | null;
  serverTime: number;
  template: FormTemplate;
}

export interface UploadedFileRef {
  fileId: string;
  fieldId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface SubmitFileRef {
  fileId: string;
  fieldId: string;
}

export interface SubmitPayload {
  answers: Record<string, unknown>;
  files: SubmitFileRef[];
  previousReceipt?: string | null;
}

export type NormalizedAnswerValue = string | number | string[] | null;

export interface NormalizedSubmitPayload {
  answers: Record<string, NormalizedAnswerValue>;
  files: SubmitFileRef[];
  previousReceipt: string | null;
}

export interface SubmitReceiptResponse {
  receipt: string;
  seq: number;
  submittedAt: number;
  idempotent?: boolean;
}

export interface SubmissionAttachmentItem {
  fileId: string;
  fieldId: string;
  ordinal: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export type SubmissionStatus = 'active' | 'deleted';

export interface AdminSubmissionRow {
  seq: number;
  receipt: string;
  previousReceipt: string | null;
  answers: Record<string, unknown>;
  files: SubmissionAttachmentItem[];
  status: SubmissionStatus;
  submittedAt: number;
  deletedAt: number | null;
}

export interface AdminCollectionConfig {
  slug: string;
  title: string;
  notice: string;
  isOpen: boolean;
  closesAt: number | null;
  updatedAt: number;
}

export interface AdminOverviewResponse {
  totalActive: number;
  todayActive: number;
  totalDeleted: number;
  totalFileBytes: number;
  orphanCandidateCount: number;
  config: AdminCollectionConfig;
}

export interface AdminSubmissionsListResponse {
  items: AdminSubmissionRow[];
  nextCursor: number | null;
  maxSeq: number;
}
