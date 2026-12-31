/**
 * ITEIForm — 高端医疗装备征集与需求调研 前后端共享核心 Schema 与 API DTO 类型契约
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

export type FileAcceptType = 'image' | 'pdf' | 'zip';

export interface FieldOption {
  label: string;
  value: string;
}

export interface FieldSchema {
  /** 稳定字段英文标识键，如 "enterprise" */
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
  accept?: ('image' | 'pdf' | 'zip')[];
  /** 单字段允许上传的最大附件数（默认 1，硬上限 5） */
  maxCount?: number;
  /** 单附件最大体积（单位 MB，十进制百万字节） */
  maxSizeMB?: number;
  /** 管理端在线汇总表与导出 Excel 的列标题 */
  excelColumn: string;
  /** 是否为主标识列（如企业名称/所在单位），用于打包附件自动命名与附件索引表 */
  isPrimaryLabel?: boolean;
}

export interface FormTemplate {
  templateId: string;
  /** 公开表单的发布版本，独立于答卷数据格式版本。 */
  version: string;
  defaultSlug: string;
  title: string;
  subtitle: string;
  fields: FieldSchema[];
}

export interface PublicQuotaStatus {
  quotaLimitBytes: number;
  remainingBytes: number;
  canUpload: boolean;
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
  quota?: PublicQuotaStatus;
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

/* ==========================================================================
 * 高端医疗装备征集与需求调研专属多主体分支类型契约 (medical-equip-v1)
 * - 企业侧产品征集：'whole'（整机企业）、'part'（零部件企业）
 * - 医院侧需求调研：'hospital'（医疗机构临床专家，对应《高端医疗装备需求调研表.xlsx》）
 * ========================================================================== */

export type EnterpriseType = 'whole' | 'part' | 'hospital';
export type RespondentType = EnterpriseType;

export type ProductType = '短板产品' | '创新产品';

export type MedicalCategory =
  | '关键零部件'
  | '关键材料'
  | '关键元器件（芯片级别）'
  | '关键试剂（必须是装备配套试剂）'
  | '关键耗材（必须是装备配套耗材）';

export type TechnicalFieldKey =
  | 'techItem'
  | 'indicator'
  | 'intl'
  | 'domestic'
  | 'goal2030'
  | 'goal2035'
  | 'evidence';

export type TechnicalFields = {
  techItem: string;
  indicator: string;
  intl: string;
  domestic: string;
  goal2030: string;
  goal2035: string;
  /** 选填，标准化后未填统一存 '' */
  evidence: string;
};

export type WholeSubformItem = TechnicalFields & {
  category: MedicalCategory;
};

export type HospitalEquipmentOrigin =
  | '进口'
  | '国产'
  | '进口与国产兼有'
  | '暂未配置';

export type HospitalTrialWillingness = '愿意' | '视情况而定' | '不愿意';

export type HospitalDemandFieldKey =
  | 'equipmentName'
  | 'targetDisease'
  | 'currentOrigin'
  | 'brandAndYear'
  | 'existingProblems'
  | 'futureRequirements'
  | 'willingToTrial';

export type HospitalDemandItem = {
  /** G1: 您认为哪些高端医疗装备还需要攻关（一个装备按照一行填写） */
  equipmentName: string;
  /** H1: 解决何种重大疾病？ */
  targetDisease: string;
  /** I1: 您当前使用的装备是进口还是国产 */
  currentOrigin: HospitalEquipmentOrigin;
  /** J1: 品牌及装机年份（当 currentOrigin === '暂未配置' 时选填，标准化为 ''） */
  brandAndYear: string;
  /** K1: 该装备存在哪些问题（当 currentOrigin === '暂未配置' 时选填，标准化为 ''） */
  existingProblems: string;
  /** L1: 对未来攻关的高端医疗装备具体功能和性能要求 */
  futureRequirements: string;
  /** M1: 装备攻关后是否愿意在临床上试用及推广 */
  willingToTrial: HospitalTrialWillingness;
};

export type EnterpriseStep1RegistrationData = {
  enterpriseType: 'whole' | 'part';
  enterprise: string;
  contactName: string;
  phone: string;
};

export type HospitalStep1RegistrationData = {
  enterpriseType: 'hospital';
  hospitalName: string;
  department: string;
  expertName: string;
  title: string;
  phone: string;
};

export type Step1RegistrationData =
  | EnterpriseStep1RegistrationData
  | HospitalStep1RegistrationData;

/** Half-open UTF-16 offsets in the associated plain text, matching DOM selections. */
export type ScriptRange = [start: number, end: number, script: 'sup' | 'sub'];
export type ScriptMap = Record<string, ScriptRange[]>;

export type WholeSubmissionAnswers = {
  scripts?: ScriptMap;
  templateVersion: 'medical-equip-v1';
  enterpriseType: 'whole';
  enterprise: string;
  contactName: string;
  phone: string;
  productName: string;
  productType: ProductType;
  whole: TechnicalFields;
  subforms: WholeSubformItem[];
};

export type PartSubmissionAnswers = {
  scripts?: ScriptMap;
  templateVersion: 'medical-equip-v1';
  enterpriseType: 'part';
  enterprise: string;
  contactName: string;
  phone: string;
  productName: string;
  category: MedicalCategory;
  supportingMachine: string;
  part: TechnicalFields;
};

export type HospitalSubmissionAnswers = {
  scripts?: ScriptMap;
  templateVersion: 'medical-equip-v1';
  enterpriseType: 'hospital';
  hospitalName: string;
  department: string;
  expertName: string;
  title: string;
  phone: string;
  demands: HospitalDemandItem[];
};

export type MedicalSubmissionAnswers =
  | WholeSubmissionAnswers
  | PartSubmissionAnswers
  | HospitalSubmissionAnswers;

export interface NormalizedSubmitPayload {
  answers: MedicalSubmissionAnswers;
  files: SubmitFileRef[];
  previousReceipt: null;
}

/* ==========================================================================
 * 提交回执与管理后台 API DTO
 * ========================================================================== */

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
  /** = usedBytes + reservedBytes */
  totalFileBytes: number;
  /** 5_000_000_000 */
  quotaLimitBytes: number;
  /** status = 'ready' */
  usedBytes: number;
  /** status IN ('uploading', 'deleting') */
  reservedBytes: number;
  /** Math.max(0, quotaLimitBytes - (usedBytes + reservedBytes)) */
  remainingBytes: number;
  orphanCandidateCount: number;
  pendingUploadCount?: number;
  latestPendingUploadAt?: number | null;
  config: AdminCollectionConfig;
  adminEmail?: string | null;
  authMode?: 'session' | 'access';
}

export interface AdminAuthSessionResponse {
  authenticated: true;
  email: string;
  username?: string | null;
  authMode?: 'session' | 'access';
}

export interface AdminSubmissionsListResponse {
  items: AdminSubmissionRow[];
  nextCursor: number | null;
  maxSeq: number;
  hasMore?: boolean;
}
