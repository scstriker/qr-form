import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Radio } from 'antd';
import type {
  EnterpriseType,
  HospitalDemandFieldKey,
  HospitalEquipmentOrigin,
  HospitalTrialWillingness,
  MedicalCategory,
  ProductType,
  PublicFormStatusResponse,
  ScriptMap,
  ScriptRange,
  MedicalSubmissionAnswers,
  SubmitPayload,
  SubmitReceiptResponse,
  TechnicalFieldKey,
  TechnicalFields,
} from '../../shared/schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FILL_GUIDE_EXAMPLES,
  FORM_TEMPLATE,
  isMedicalSubmissionAnswers,
  HOSPITAL_DEMAND_FIELD_DEFS,
  HOSPITAL_EQUIPMENT_ORIGIN_OPTIONS,
  HOSPITAL_TRIAL_WILLINGNESS_OPTIONS,
  MAX_HOSPITAL_DEMANDS_COUNT,
  MAX_SUBFORMS_COUNT,
  MAX_SUBMIT_PAYLOAD_BYTES,
  PART_CATEGORIES,
  PRODUCT_TYPE_OPTIONS,
  RESPONDENT_CHANNEL_OPTIONS,
  TECHNICAL_FIELD_DEFS,
  WHOLE_SUBFORM_CATEGORIES,
} from '../../shared/template';
import {
  MAX_CONTACT_NAME_LENGTH,
  MAX_ENTERPRISE_NAME_LENGTH,
  MAX_HOSPITAL_DEPARTMENT_LENGTH,
  MAX_HOSPITAL_EXPERT_NAME_LENGTH,
  MAX_HOSPITAL_NAME_LENGTH,
  MAX_HOSPITAL_TITLE_LENGTH,
  MAX_PRODUCT_NAME_LENGTH,
  MAX_SUPPORTING_MACHINE_LENGTH,
  validateStep1Registration,
  validateSubmissionPayload,
} from '../../shared/validator';
import { AppShell } from '../components/AppShell';
import { scriptText } from '../components/ScriptText';
import { ScriptField } from './ScriptField';
import { ReceiptView, type ReceiptDownloadPayload } from './ReceiptView';
import { TemplateDownloadBar } from './TemplateDownloadBar';
import {
  ZipFileUpload,
  purgeLegacyFillCaches,
  type ZipUploadItemState,
} from './ZipFileUpload';

export interface FillPageProps {
  slug?: string;
}

type FillStep = 1 | 2 | 3;
type WholeGuideTab = 'primary' | 'subform';

interface UiWholeSubform {
  uiId: string;
  collapsed: boolean;
  category: MedicalCategory | '';
  fields: TechnicalFields;
}

interface UiHospitalDemand {
  uiId: string;
  collapsed: boolean;
  equipmentName: string;
  targetDisease: string;
  currentOrigin: HospitalEquipmentOrigin | '';
  brandAndYear: string;
  existingProblems: string;
  futureRequirements: string;
  willingToTrial: HospitalTrialWillingness | '';
}

export interface SubmittedReceiptMeta {
  receipt: string;
  seq?: number;
  submittedAt?: number;
  unitLabel?: string;
  respondentTypeLabel?: string;
  downloadPayload?: ReceiptDownloadPayload | null;
}

const STEP1_ERROR_KEYS: ReadonlySet<string> = new Set([
  'enterpriseType',
  'enterprise',
  'contactName',
  'hospitalName',
  'department',
  'expertName',
  'title',
  'phone',
]);

function readUrlPresetSide(): EnterpriseType | '' {
  if (typeof window === 'undefined' || !window.location?.search) {
    return '';
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('side') ?? params.get('type') ?? '').trim();
    if (raw === 'whole' || raw === 'part' || raw === 'hospital') {
      return raw;
    }
  } catch {
    // Ignore malformed query string
  }
  return '';
}

const DEFAULT_STICKY_HEADER_HEIGHT = 112;
const STICKY_HEADER_GAP = 16;

function measureStickyTopPx(): number {
  if (typeof document === 'undefined') {
    return DEFAULT_STICKY_HEADER_HEIGHT + STICKY_HEADER_GAP;
  }
  const headerEl = document.querySelector<HTMLElement>('.itei-header-wrap');
  const height = headerEl ? headerEl.offsetHeight : 0;
  return (height > 0 ? height : DEFAULT_STICKY_HEADER_HEIGHT) + STICKY_HEADER_GAP;
}

function detectDesktopGuideDefault(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof window.innerWidth === 'number' && window.innerWidth < 860) {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(max-width: 859px)').matches) {
        return false;
      }
    } catch {
      // Ignore matchMedia errors
    }
  }
  return true;
}

function createEmptyTechnicalFields(): TechnicalFields {
  return {
    techItem: '',
    indicator: '',
    intl: '',
    domestic: '',
    goal2030: '',
    goal2035: '',
    evidence: '',
  };
}

function createEmptyHospitalDemand(uiId: string): UiHospitalDemand {
  return {
    uiId,
    collapsed: false,
    equipmentName: '',
    targetDisease: '',
    currentOrigin: '',
    brandAndYear: '',
    existingProblems: '',
    futureRequirements: '',
    willingToTrial: '',
  };
}

function hasAnyTechnicalFieldContent(fields: TechnicalFields): boolean {
  return TECHNICAL_FIELD_DEFS.some((def) => fields[def.key].trim().length > 0);
}

function isSubformNonEmpty(sub: UiWholeSubform): boolean {
  return sub.category !== '' || hasAnyTechnicalFieldContent(sub.fields);
}

function isHospitalDemandNonEmpty(item: UiHospitalDemand): boolean {
  return (
    item.equipmentName.trim().length > 0 ||
    item.targetDisease.trim().length > 0 ||
    item.currentOrigin !== '' ||
    item.brandAndYear.trim().length > 0 ||
    item.existingProblems.trim().length > 0 ||
    item.futureRequirements.trim().length > 0 ||
    item.willingToTrial !== ''
  );
}

function formatSubformCardTitle(sub: UiWholeSubform, idx?: number, ranges?: ScriptRange[]) {
  const cat = sub.category.trim();
  const tech = sub.fields.techItem.trim();
  if (cat && tech) {
    return <>{cat} · {scriptText(sub.fields.techItem, ranges)}</>;
  }
  if (cat) {
    return cat;
  }
  return typeof idx === 'number' ? `配套部件 ${idx + 1}` : '待填写配套部件';
}

function formatHospitalDemandCardTitle(item: UiHospitalDemand, idx: number, ranges?: ScriptRange[]) {
  const eq = item.equipmentName.trim();
  if (eq) {
    return <>攻关装备 {idx + 1} · {scriptText(item.equipmentName, ranges)}</>;
  }
  return `攻关装备 ${idx + 1}`;
}

function resolveRespondentTypeLabel(type: EnterpriseType | ''): string {
  if (type === 'whole') return '整机企业';
  if (type === 'part') return '零部件企业';
  if (type === 'hospital') return '医疗机构';
  return '—';
}

function resolveHeaderTitle(
  type: EnterpriseType | '',
  step: FillStep,
  urlPresetSide: EnterpriseType | '',
  hasSubmittedReceipt: boolean,
): string {
  const activeChannel = hasSubmittedReceipt ? type || urlPresetSide : type;
  if (urlPresetSide === '' && step === 1 && !hasSubmittedReceipt) {
    return '高端医疗装备征集与需求调研';
  }
  if (activeChannel === 'hospital') return '高端医疗装备需求调研';
  if (activeChannel === 'whole' || activeChannel === 'part') {
    return '高端医疗装备产品征集';
  }
  return '高端医疗装备征集与需求调研';
}

function shiftIndexedFields<T>(
  prev: Record<string, T>,
  prefix: 'subforms' | 'demands',
  removedIdx: number,
): Record<string, T> {
  if (removedIdx < 0) return prev;
  const next: Record<string, T> = {};
  const re = new RegExp(`^${prefix}\\.(\\d+)(?:\\.(.+))?$`);
  for (const [k, v] of Object.entries(prev)) {
    const m = re.exec(k);
    if (!m || m[1] === undefined) {
      next[k] = v;
      continue;
    }
    const idx = Number(m[1]);
    if (idx === removedIdx) continue;
    const nextIdx = idx > removedIdx ? idx - 1 : idx;
    const nextKey = m[2] ? `${prefix}.${nextIdx}.${m[2]}` : `${prefix}.${nextIdx}`;
    next[nextKey] = v;
  }
  return next;
}

function renderCharCounter(value: string, maxLength: number): React.ReactNode {
  const len = value.length;
  const threshold = Math.ceil(maxLength * 0.85);
  if (len < threshold) return null;
  const isOver = len > maxLength;
  return (
    <span
      className={isOver ? 'itei-char-counter itei-char-counter--over' : 'itei-char-counter'}
      aria-live={isOver ? 'polite' : undefined}
    >
      {isOver ? `${len} / ${maxLength}（超出上限）` : `${len} / ${maxLength}`}
    </span>
  );
}

function formatZipBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '0 B';
  }
  if (sizeBytes >= 1_000_000) {
    return `${(sizeBytes / 1_000_000).toFixed(2)} MB（${sizeBytes} 字节）`;
  }
  return `${(sizeBytes / 1_000).toFixed(1)} KB（${sizeBytes} 字节）`;
}

function generateUuidV4(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function ensureErrorPrefix(msg: string): string {
  const trimmed = msg.trim();
  return trimmed.startsWith('错误：')
    ? trimmed
    : `错误：${trimmed || '操作未能完成，请检查后重试'}`;
}

function errorKeyToDomId(errorKey: string): string {
  if (errorKey === 'files' || errorKey === EVIDENCE_ZIP_FIELD_ID) {
    return 'field-files';
  }
  return `field-${errorKey.replace(/\./g, '-')}`;
}

function scrollAndFocusField(errorKey: string): void {
  if (typeof document === 'undefined') return;
  const domId = errorKeyToDomId(errorKey);

  setTimeout(() => {
    const target = document.getElementById(domId);
    if (!target) return;

    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    const focusEl =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLButtonElement
        ? target
        : target.querySelector<HTMLElement>(
            'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]',
          ) ?? target;

    if (typeof focusEl.focus === 'function') {
      try {
        focusEl.focus({ preventScroll: true });
      } catch {
        focusEl.focus();
      }
    }
  }, 0);
}

function buildOrderedStep1Keys(branch: EnterpriseType | ''): string[] {
  if (branch === 'hospital') {
    return [
      'enterpriseType',
      'hospitalName',
      'department',
      'expertName',
      'title',
      'phone',
    ];
  }
  return ['enterpriseType', 'enterprise', 'contactName', 'phone'];
}

function buildOrderedStep2Keys(
  branch: EnterpriseType | '',
  subformCount: number,
  demandCount: number,
): string[] {
  if (branch === 'hospital') {
    const keys: string[] = ['demands'];
    for (let i = 0; i < demandCount; i += 1) {
      keys.push(`demands.${i}`);
      for (const def of HOSPITAL_DEMAND_FIELD_DEFS) {
        keys.push(`demands.${i}.${def.key}`);
      }
    }
    return keys;
  }

  const keys: string[] = ['productName'];
  if (branch === 'whole') {
    keys.push('productType', 'whole');
    for (const def of TECHNICAL_FIELD_DEFS) {
      keys.push(`whole.${def.key}`);
    }
    keys.push('subforms');
    for (let i = 0; i < subformCount; i += 1) {
      keys.push(`subforms.${i}`, `subforms.${i}.category`);
      for (const def of TECHNICAL_FIELD_DEFS) {
        keys.push(`subforms.${i}.${def.key}`);
      }
    }
  } else if (branch === 'part') {
    keys.push('category', 'supportingMachine', 'part');
    for (const def of TECHNICAL_FIELD_DEFS) {
      keys.push(`part.${def.key}`);
    }
  }
  keys.push('files', EVIDENCE_ZIP_FIELD_ID);
  return keys;
}

function resolveFirstErrorKey(
  errors: Record<string, string>,
  orderedCandidates: readonly string[],
): string | undefined {
  for (const candidate of orderedCandidates) {
    if (Object.prototype.hasOwnProperty.call(errors, candidate)) {
      return candidate;
    }
  }
  return Object.keys(errors)[0];
}

export const FillPage: React.FC<FillPageProps> = ({ slug }) => {
  const effectiveSlug = useMemo(() => {
    const trimmed = typeof slug === 'string' ? slug.trim() : '';
    return trimmed.length > 0 ? trimmed : FORM_TEMPLATE.defaultSlug;
  }, [slug]);

  const [formStatus, setFormStatus] = useState<PublicFormStatusResponse | null>(
    null,
  );
  const [statusError, setStatusError] = useState<string | null>(null);
  const [submitClosed, setSubmitClosed] = useState(false);

  const [step, setStep] = useState<FillStep>(1);
  const [uploadGenerationKey, setUploadGenerationKey] = useState<number>(0);

  // URL ?side direct QR state & collapsible role switcher
  const [urlPresetSide, setUrlPresetSide] = useState<EnterpriseType | ''>(() =>
    readUrlPresetSide(),
  );
  const [rolePickerExpanded, setRolePickerExpanded] = useState<boolean>(
    () => readUrlPresetSide() === '',
  );

  // Step 1 in-memory fields (Enterprise vs Hospital)
  const [enterpriseType, setEnterpriseType] = useState<EnterpriseType | ''>('');
  const [enterprise, setEnterprise] = useState<string>('');
  const [contactName, setContactName] = useState<string>('');
  const [hospitalName, setHospitalName] = useState<string>('');
  const [department, setDepartment] = useState<string>('');
  const [expertName, setExpertName] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [phone, setPhone] = useState<string>('');

  // Step 2 Enterprise product fields
  const [scripts, setScripts] = useState<ScriptMap>({});
  const updateScripts = (key: string, ranges: ScriptRange[]) => {
    setScripts((prev) => {
      if (!ranges.length && !prev[key]) return prev;
      const next = { ...prev };
      if (ranges.length) next[key] = ranges;
      else delete next[key];
      return next;
    });
  };
  const [productName, setProductName] = useState<string>('');
  const [productType, setProductType] = useState<ProductType | ''>('');
  const [wholeFields, setWholeFields] = useState<TechnicalFields>(
    createEmptyTechnicalFields,
  );
  const [subforms, setSubforms] = useState<UiWholeSubform[]>([]);

  const [partCategory, setPartCategory] = useState<MedicalCategory | ''>('');
  const [supportingMachine, setSupportingMachine] = useState<string>('');
  const [partFields, setPartFields] = useState<TechnicalFields>(
    createEmptyTechnicalFields,
  );

  const [zipItem, setZipItem] = useState<ZipUploadItemState | null>(null);

  // Step 2 Hospital clinical demand items (1..20)
  const demandUidSeqRef = useRef<number>(1);
  const [demands, setDemands] = useState<UiHospitalDemand[]>(() => [
    createEmptyHospitalDemand('demand-1'),
  ]);

  // Step 2 Non-Modal Reference Panel state
  const [guideExpanded, setGuideExpanded] = useState<boolean>(() =>
    detectDesktopGuideDefault(),
  );
  const [wholeGuideTab, setWholeGuideTab] = useState<WholeGuideTab>('primary');
  const [activeGuideKey, setActiveGuideKey] = useState<string | null>(null);
  const [activeFieldId, setActiveFieldId] = useState<string | null>(null);

  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const guideAsideRef = useRef<HTMLElement | null>(null);
  const guideBodyRef = useRef<HTMLDivElement | null>(null);
  const guideShiftYRef = useRef<number>(0);
  const activeGuideKeyRef = useRef<string | null>(null);
  activeGuideKeyRef.current = activeGuideKey;
  const activeFieldIdRef = useRef<string | null>(null);
  activeFieldIdRef.current = activeFieldId;
  const wholeGuideTabRef = useRef<WholeGuideTab>(wholeGuideTab);
  wholeGuideTabRef.current = wholeGuideTab;
  const guideExpandedRef = useRef<boolean>(guideExpanded);
  guideExpandedRef.current = guideExpanded;

  // Feedback, dialogs, and receipt state
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [receiptMeta, setReceiptMeta] = useState<SubmittedReceiptMeta | null>(
    null,
  );

  const [pendingTypeSwitch, setPendingTypeSwitch] =
    useState<EnterpriseType | null>(null);
  const [pendingDeleteSubformId, setPendingDeleteSubformId] = useState<
    string | null
  >(null);
  const [pendingDeleteDemandId, setPendingDeleteDemandId] = useState<
    string | null
  >(null);

  const subformUidSeqRef = useRef<number>(0);
  const subformsRef = useRef<UiWholeSubform[]>(subforms);
  subformsRef.current = subforms;
  const demandsRef = useRef<UiHospitalDemand[]>(demands);
  demandsRef.current = demands;

  const idempotencyKeyRef = useRef<string>('');
  if (!idempotencyKeyRef.current) {
    idempotencyKeyRef.current = generateUuidV4();
  }
  const lockedRetryRequestRef = useRef<{
    key: string;
    serializedBody: string;
  } | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);
  const isSubmittingRef = useRef(false);
  const statusGenerationRef = useRef(0);
  const statusAbortRef = useRef<AbortController | null>(null);

  const rotateIdempotencyKey = useCallback(() => {
    idempotencyKeyRef.current = generateUuidV4();
    lockedRetryRequestRef.current = null;
  }, []);

  const clearSingleFieldError = useCallback((errorKey: string) => {
    setFieldErrors((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, errorKey)) {
        return prev;
      }
      const next = { ...prev };
      delete next[errorKey];
      return next;
    });
    setGlobalError(null);
  }, []);

  const makeInitialDemandList = useCallback((): UiHospitalDemand[] => {
    demandUidSeqRef.current += 1;
    return [createEmptyHospitalDemand(`demand-${demandUidSeqRef.current}`)];
  }, []);

  const resetAllFormInputs = useCallback(() => {
    const presetSide = readUrlPresetSide();
    setUrlPresetSide(presetSide);
    setRolePickerExpanded(presetSide === '');
    setEnterpriseType(presetSide);
    setEnterprise('');
    setContactName('');
    setHospitalName('');
    setDepartment('');
    setExpertName('');
    setTitle('');
    setPhone('');
    setScripts({});
    setProductName('');
    setProductType('');
    setWholeFields(createEmptyTechnicalFields());
    setSubforms([]);
    setPartCategory('');
    setSupportingMachine('');
    setPartFields(createEmptyTechnicalFields());
    setZipItem(null);
    setDemands(makeInitialDemandList());
    setGuideExpanded(detectDesktopGuideDefault());
    setWholeGuideTab('primary');
    setActiveGuideKey(null);
    setActiveFieldId(null);
    guideShiftYRef.current = 0;
    setFieldErrors({});
    setGlobalError(null);
    submitAbortRef.current?.abort();
    submitAbortRef.current = null;
    isSubmittingRef.current = false;
    setIsSubmitting(false);
    statusGenerationRef.current += 1;
    statusAbortRef.current?.abort();
    statusAbortRef.current = null;
    setFormStatus(null);
    setStatusError(null);
    setSubmitClosed(false);
    setPendingTypeSwitch(null);
    setPendingDeleteSubformId(null);
    setPendingDeleteDemandId(null);
    setUploadGenerationKey((prev) => prev + 1);
    rotateIdempotencyKey();
  }, [makeInitialDemandList, rotateIdempotencyKey]);

  useEffect(() => {
    return () => {
      submitAbortRef.current?.abort();
      submitAbortRef.current = null;
      statusAbortRef.current?.abort();
      statusAbortRef.current = null;
    };
  }, []);

  const resetAllToBlank = useCallback(() => {
    purgeLegacyFillCaches();
    resetAllFormInputs();
    setStep(1);
    setReceiptMeta(null);
  }, [resetAllFormInputs]);

  const fetchPublicStatus = useCallback(async (targetSlug: string) => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    const generation = statusGenerationRef.current + 1;
    statusGenerationRef.current = generation;
    const isStaleStatus = () =>
      generation !== statusGenerationRef.current || controller.signal.aborted;

    try {
      const res = await fetch(
        `/api/v1/form/${encodeURIComponent(targetSlug)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: controller.signal,
        },
      );
      if (isStaleStatus()) {
        return;
      }
      if (!res.ok) {
        let msg = `错误：无法加载征集表单状态（HTTP ${res.status}）`;
        try {
          const body = (await res.json()) as { error?: string; message?: string };
          if (typeof body?.error === 'string') {
            msg = ensureErrorPrefix(body.error);
          } else if (typeof body?.message === 'string') {
            msg = ensureErrorPrefix(body.message);
          }
        } catch {
          // Use default HTTP status error
        }
        if (isStaleStatus()) {
          return;
        }
        setStatusError(msg);
        return;
      }
      const data = (await res.json()) as PublicFormStatusResponse;
      if (isStaleStatus()) {
        return;
      }
      setFormStatus(data);
      setStatusError(null);
    } catch {
      if (isStaleStatus()) {
        return;
      }
      setStatusError('错误：无法连接服务器读取表单状态，请检查网络后刷新重试');
    } finally {
      if (statusAbortRef.current === controller) {
        statusAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    resetAllToBlank();
    void fetchPublicStatus(effectiveSlug);
  }, [effectiveSlug, fetchPublicStatus, resetAllToBlank]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        resetAllToBlank();
        void fetchPublicStatus(effectiveSlug);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [effectiveSlug, fetchPublicStatus, resetAllToBlank]);

  const isOpen = statusError || submitClosed ? false : (formStatus?.isOpen ?? true);
  const resolvedSlug = formStatus?.slug || effectiveSlug;
  const quotaCanUpload = formStatus?.quota?.canUpload ?? true;
  const noticeText = formStatus?.notice?.trim() ?? '';

  const hasWholeExclusiveContent = useMemo(
    () =>
      productType !== '' ||
      hasAnyTechnicalFieldContent(wholeFields) ||
      subforms.length > 0,
    [productType, subforms.length, wholeFields],
  );

  const hasPartExclusiveContent = useMemo(
    () =>
      partCategory !== '' ||
      supportingMachine.trim().length > 0 ||
      hasAnyTechnicalFieldContent(partFields),
    [partCategory, partFields, supportingMachine],
  );

  const hasAnyEnterpriseContent = useMemo(
    () =>
      enterprise.trim().length > 0 ||
      contactName.trim().length > 0 ||
      phone.trim().length > 0 ||
      productName.trim().length > 0 ||
      hasWholeExclusiveContent ||
      hasPartExclusiveContent ||
      zipItem !== null,
    [
      contactName,
      enterprise,
      hasPartExclusiveContent,
      hasWholeExclusiveContent,
      phone,
      productName,
      zipItem,
    ],
  );

  const hasAnyHospitalContent = useMemo(
    () =>
      hospitalName.trim().length > 0 ||
      department.trim().length > 0 ||
      expertName.trim().length > 0 ||
      title.trim().length > 0 ||
      phone.trim().length > 0 ||
      demands.some(isHospitalDemandNonEmpty) ||
      demands.length > 1,
    [demands, department, expertName, hospitalName, phone, title],
  );

  const applyEnterpriseTypeSwitch = useCallback(
    (nextType: EnterpriseType) => {
      const switchingTrack =
        (enterpriseType === 'hospital' && nextType !== 'hospital') ||
        (enterpriseType !== '' &&
          enterpriseType !== 'hospital' &&
          nextType === 'hospital');

      // Switching enterprise types preserves just the shared product name.
      setScripts((prev): ScriptMap => !switchingTrack && prev.productName
        ? { productName: prev.productName } : {});
      if (switchingTrack) {
        if (nextType === 'hospital') {
          setEnterprise('');
          setContactName('');
          setPhone('');
          setProductName('');
          setProductType('');
          setWholeFields(createEmptyTechnicalFields());
          setSubforms([]);
          setPartCategory('');
          setSupportingMachine('');
          setPartFields(createEmptyTechnicalFields());
          setZipItem(null);
          setUploadGenerationKey((prev) => prev + 1);
          setDemands(makeInitialDemandList());
        } else {
          setHospitalName('');
          setDepartment('');
          setExpertName('');
          setTitle('');
          setPhone('');
          setDemands(makeInitialDemandList());
        }
        setFieldErrors({});
      } else {
        if (nextType === 'part') {
          setProductType('');
          setWholeFields(createEmptyTechnicalFields());
          setSubforms([]);
        } else if (nextType === 'whole') {
          setPartCategory('');
          setSupportingMachine('');
          setPartFields(createEmptyTechnicalFields());
        }
        setFieldErrors((prev) => {
          const next: Record<string, string> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (STEP1_ERROR_KEYS.has(k) && k !== 'enterpriseType') {
              next[k] = v;
            }
          }
          return next;
        });
      }

      if (urlPresetSide !== '' && urlPresetSide !== nextType) {
        setUrlPresetSide(nextType);
      }
      setEnterpriseType(nextType);
      setPendingTypeSwitch(null);
      setGlobalError(null);
      rotateIdempotencyKey();
    },
    [enterpriseType, makeInitialDemandList, rotateIdempotencyKey, urlPresetSide],
  );

  const handleEnterpriseTypeSelect = useCallback(
    (nextType: EnterpriseType) => {
      if (nextType === enterpriseType) return;

      if (
        (enterpriseType === 'whole' || enterpriseType === 'part') &&
        nextType === 'hospital' &&
        hasAnyEnterpriseContent
      ) {
        setPendingTypeSwitch('hospital');
        return;
      }
      if (
        enterpriseType === 'hospital' &&
        (nextType === 'whole' || nextType === 'part') &&
        hasAnyHospitalContent
      ) {
        setPendingTypeSwitch(nextType);
        return;
      }

      if (
        enterpriseType === 'whole' &&
        nextType === 'part' &&
        hasWholeExclusiveContent
      ) {
        setPendingTypeSwitch('part');
        return;
      }
      if (
        enterpriseType === 'part' &&
        nextType === 'whole' &&
        hasPartExclusiveContent
      ) {
        setPendingTypeSwitch('whole');
        return;
      }

      applyEnterpriseTypeSwitch(nextType);
    },
    [
      applyEnterpriseTypeSwitch,
      enterpriseType,
      hasAnyEnterpriseContent,
      hasAnyHospitalContent,
      hasPartExclusiveContent,
      hasWholeExclusiveContent,
    ],
  );

  const handlePhoneInput = useCallback(
    (rawValue: string) => {
      const cleaned =
        enterpriseType === 'hospital'
          ? rawValue.replace(/[^\d-]+/g, '').slice(0, 24)
          : rawValue.replace(/\D+/g, '').slice(0, 11);
      setPhone(cleaned);
      clearSingleFieldError('phone');
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, enterpriseType, rotateIdempotencyKey],
  );

  const handleStep1Next = useCallback(() => {
    const step1Payload =
      enterpriseType === 'hospital'
        ? {
            enterpriseType: 'hospital',
            hospitalName,
            department,
            expertName,
            title,
            phone,
          }
        : {
            enterpriseType: enterpriseType || undefined,
            enterprise,
            contactName,
            phone,
          };

    const check = validateStep1Registration(step1Payload);

    if (!check.success) {
      setFieldErrors((prev) => ({
        ...prev,
        ...check.fieldErrors,
      }));
      const firstKey = resolveFirstErrorKey(
        check.fieldErrors,
        buildOrderedStep1Keys(enterpriseType),
      );
      if (firstKey) {
        scrollAndFocusField(firstKey);
      }
      return;
    }

    if (check.data.enterpriseType === 'hospital') {
      setHospitalName(check.data.hospitalName);
      setDepartment(check.data.department);
      setExpertName(check.data.expertName);
      setTitle(check.data.title);
      setPhone(check.data.phone);
      if (demands.length === 0) {
        setDemands(makeInitialDemandList());
      }
    } else {
      setEnterprise(check.data.enterprise);
      setContactName(check.data.contactName);
      setPhone(check.data.phone);
    }

    setFieldErrors((prev) => {
      const next = { ...prev };
      for (const k of STEP1_ERROR_KEYS) {
        delete next[k];
      }
      return next;
    });
    setGlobalError(null);
    setStep(2);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [
    contactName,
    demands.length,
    department,
    enterprise,
    enterpriseType,
    expertName,
    hospitalName,
    makeInitialDemandList,
    phone,
    title,
  ]);

  const handleWholeTechFieldChange = useCallback(
    (key: TechnicalFieldKey, value: string) => {
      setWholeFields((prev) => ({ ...prev, [key]: value }));
      clearSingleFieldError(`whole.${key}`);
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const handlePartTechFieldChange = useCallback(
    (key: TechnicalFieldKey, value: string) => {
      setPartFields((prev) => ({ ...prev, [key]: value }));
      clearSingleFieldError(`part.${key}`);
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const handleAddSubform = useCallback(() => {
    if (subforms.length >= MAX_SUBFORMS_COUNT) return;
    subformUidSeqRef.current += 1;
    const newItem: UiWholeSubform = {
      uiId: `subform-${subformUidSeqRef.current}`,
      collapsed: false,
      category: '',
      fields: createEmptyTechnicalFields(),
    };
    setSubforms((prev) => [...prev, newItem]);
    setWholeGuideTab('subform');
    clearSingleFieldError('subforms');
    rotateIdempotencyKey();
  }, [clearSingleFieldError, rotateIdempotencyKey, subforms.length]);

  const handleToggleSubformCollapse = useCallback((uiId: string) => {
    setSubforms((prev) =>
      prev.map((item) =>
        item.uiId === uiId ? { ...item, collapsed: !item.collapsed } : item,
      ),
    );
  }, []);

  const handleSubformCategoryChange = useCallback(
    (index: number, uiId: string, nextCategory: MedicalCategory | '') => {
      setSubforms((prev) =>
        prev.map((item) =>
          item.uiId === uiId ? { ...item, category: nextCategory } : item,
        ),
      );
      clearSingleFieldError(`subforms.${index}.category`);
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const handleSubformTechFieldChange = useCallback(
    (
      index: number,
      uiId: string,
      key: TechnicalFieldKey,
      nextValue: string,
    ) => {
      setSubforms((prev) =>
        prev.map((item) =>
          item.uiId === uiId
            ? { ...item, fields: { ...item.fields, [key]: nextValue } }
            : item,
        ),
      );
      clearSingleFieldError(`subforms.${index}.${key}`);
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const executeRemoveSubform = useCallback(
    (uiId: string) => {
      const removedIdx = subformsRef.current.findIndex((item) => item.uiId === uiId);
      setSubforms((prev) => prev.filter((item) => item.uiId !== uiId));
      setFieldErrors((prev) => shiftIndexedFields(prev, 'subforms', removedIdx));
      setScripts((prev) => shiftIndexedFields(prev, 'subforms', removedIdx));
      setPendingDeleteSubformId(null);
      rotateIdempotencyKey();
    },
    [rotateIdempotencyKey],
  );

  const handleRequestDeleteSubform = useCallback(
    (sub: UiWholeSubform) => {
      if (isSubformNonEmpty(sub)) {
        setPendingDeleteSubformId(sub.uiId);
        return;
      }
      executeRemoveSubform(sub.uiId);
    },
    [executeRemoveSubform],
  );

  // Hospital clinical demand item handlers
  const handleAddDemand = useCallback(() => {
    if (demands.length >= MAX_HOSPITAL_DEMANDS_COUNT) return;
    demandUidSeqRef.current += 1;
    const newItem = createEmptyHospitalDemand(`demand-${demandUidSeqRef.current}`);
    setDemands((prev) => [...prev, newItem]);
    clearSingleFieldError('demands');
    rotateIdempotencyKey();
  }, [clearSingleFieldError, demands.length, rotateIdempotencyKey]);

  const handleToggleDemandCollapse = useCallback((uiId: string) => {
    setDemands((prev) =>
      prev.map((item) =>
        item.uiId === uiId ? { ...item, collapsed: !item.collapsed } : item,
      ),
    );
  }, []);

  const handleDemandFieldChange = useCallback(
    (
      index: number,
      uiId: string,
      key: HospitalDemandFieldKey,
      nextValue: string,
    ) => {
      setDemands((prev) =>
        prev.map((item) => {
          if (item.uiId !== uiId) return item;
          return {
            ...item,
            [key]: nextValue,
          };
        }),
      );
      clearSingleFieldError(`demands.${index}.${key}`);
      if (key === 'currentOrigin' && nextValue === '暂未配置') {
        clearSingleFieldError(`demands.${index}.brandAndYear`);
        clearSingleFieldError(`demands.${index}.existingProblems`);
      }
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const executeRemoveDemand = useCallback(
    (uiId: string) => {
      const removedIdx = demandsRef.current.findIndex((item) => item.uiId === uiId);
      setDemands((prev) => {
        const filtered = prev.filter((item) => item.uiId !== uiId);
        return filtered.length > 0 ? filtered : makeInitialDemandList();
      });
      setFieldErrors((prev) => shiftIndexedFields(prev, 'demands', removedIdx));
      setScripts((prev) => shiftIndexedFields(prev, 'demands', removedIdx));
      setPendingDeleteDemandId(null);
      rotateIdempotencyKey();
    },
    [makeInitialDemandList, rotateIdempotencyKey],
  );

  const handleRequestDeleteDemand = useCallback(
    (item: UiHospitalDemand) => {
      if (demands.length <= 1) return;
      if (isHospitalDemandNonEmpty(item)) {
        setPendingDeleteDemandId(item.uiId);
        return;
      }
      executeRemoveDemand(item.uiId);
    },
    [demands.length, executeRemoveDemand],
  );

  const handleZipChange = useCallback(
    (nextItem: ZipUploadItemState | null) => {
      setZipItem((prev) => {
        const changedIdentity =
          prev?.localId !== nextItem?.localId ||
          prev?.fileId !== nextItem?.fileId ||
          (prev !== null && nextItem === null);
        if (changedIdentity) {
          rotateIdempotencyKey();
        }
        return nextItem;
      });
      clearSingleFieldError('files');
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const buildCandidatePayload = useCallback((): SubmitPayload => {
    const visibleScripts = { ...scripts };
    if (enterpriseType === 'hospital') {
      demands.forEach((item, i) => {
        if (item.currentOrigin === '暂未配置') delete visibleScripts['demands.' + i + '.brandAndYear'];
      });
    }
    const formatting = Object.keys(visibleScripts).length ? { scripts: visibleScripts } : {};
    if (enterpriseType === 'hospital') {
      return {
        answers: {
          ...formatting,
          enterpriseType: 'hospital',
          hospitalName,
          department,
          expertName,
          title,
          phone,
          demands: demands.map((item) => ({
            equipmentName: item.equipmentName,
            targetDisease: item.targetDisease,
            currentOrigin: item.currentOrigin,
            brandAndYear:
              item.currentOrigin === '暂未配置' ? '' : item.brandAndYear,
            existingProblems: item.existingProblems,
            futureRequirements: item.futureRequirements,
            willingToTrial: item.willingToTrial,
          })),
        },
        files: [],
      };
    }

    const files =
      zipItem && zipItem.status === 'done' && zipItem.fileId
        ? [{ fileId: zipItem.fileId, fieldId: EVIDENCE_ZIP_FIELD_ID }]
        : [];

    if (enterpriseType === 'whole') {
      return {
        answers: {
          ...formatting,
          enterpriseType: 'whole',
          enterprise,
          contactName,
          phone,
          productName,
          productType,
          whole: { ...wholeFields },
          subforms: subforms.map((sub) => ({
            category: sub.category,
            ...sub.fields,
          })),
        },
        files,
      };
    }

    return {
      answers: {
        ...formatting,
        enterpriseType: enterpriseType || undefined,
        enterprise,
        contactName,
        phone,
        productName,
        category: partCategory,
        supportingMachine,
        part: { ...partFields },
      },
      files,
    };
  }, [
    contactName,
    scripts,
    demands,
    department,
    enterprise,
    enterpriseType,
    expertName,
    hospitalName,
    partCategory,
    partFields,
    phone,
    productName,
    productType,
    subforms,
    supportingMachine,
    title,
    wholeFields,
    zipItem,
  ]);

  const applyValidationFailuresAndFocus = useCallback(
    (errorsMap: Record<string, string>) => {
      setFieldErrors(errorsMap);
      if (errorsMap._form) setGlobalError(errorsMap._form);

      const errorSubformIndices = new Set<number>();
      const errorDemandIndices = new Set<number>();
      for (const key of Object.keys(errorsMap)) {
        const subMatch = /^subforms\.(\d+)(?:\.|$)/.exec(key);
        if (subMatch && subMatch[1] !== undefined) {
          errorSubformIndices.add(Number(subMatch[1]));
        }
        const demandMatch = /^demands\.(\d+)(?:\.|$)/.exec(key);
        if (demandMatch && demandMatch[1] !== undefined) {
          errorDemandIndices.add(Number(demandMatch[1]));
        }
      }

      if (errorSubformIndices.size > 0) {
        setSubforms((prev) =>
          prev.map((item, idx) =>
            errorSubformIndices.has(idx) && item.collapsed
              ? { ...item, collapsed: false }
              : item,
          ),
        );
      }

      if (errorDemandIndices.size > 0) {
        setDemands((prev) =>
          prev.map((item, idx) =>
            errorDemandIndices.has(idx) && item.collapsed
              ? { ...item, collapsed: false }
              : item,
          ),
        );
      }

      const step1First = resolveFirstErrorKey(
        errorsMap,
        buildOrderedStep1Keys(enterpriseType),
      );
      if (
        step1First &&
        Object.prototype.hasOwnProperty.call(errorsMap, step1First) &&
        STEP1_ERROR_KEYS.has(step1First)
      ) {
        setStep(1);
        scrollAndFocusField(step1First);
        return;
      }

      setStep(2);
      const step2Ordered = buildOrderedStep2Keys(
        enterpriseType,
        subforms.length,
        demands.length,
      );
      const firstKey = resolveFirstErrorKey(errorsMap, step2Ordered);
      if (firstKey) {
        scrollAndFocusField(firstKey);
      }
    },
    [demands.length, enterpriseType, subforms.length],
  );

  const handleProceedToReview = useCallback(() => {
    if (enterpriseType !== 'hospital') {
      if (
        zipItem &&
        (zipItem.status === 'validating' ||
          zipItem.status === 'uploading' ||
          zipItem.status === 'verifying')
      ) {
        const msg =
          '错误：证明材料压缩包正在上传或等待服务端确认，请稍候或移除附件后再继续';
        setFieldErrors((prev) => ({ ...prev, files: msg }));
        scrollAndFocusField('files');
        return;
      }

      if (zipItem && zipItem.status === 'error') {
        const msg =
          '错误：当前所选压缩包未上传成功，请更换有效 ZIP 或点击“移除”放弃附件后继续';
        setFieldErrors((prev) => ({ ...prev, files: msg }));
        scrollAndFocusField('files');
        return;
      }
    }

    const candidate = buildCandidatePayload();
    const result = validateSubmissionPayload(FORM_TEMPLATE, candidate);

    if (!result.success) {
      applyValidationFailuresAndFocus(result.fieldErrors);
      return;
    }

    const normalizedWirePayload = {
      answers: result.data.answers,
      files: result.data.files,
    };
    const byteLength = new TextEncoder().encode(
      JSON.stringify(normalizedWirePayload),
    ).byteLength;

    if (byteLength > MAX_SUBMIT_PAYLOAD_BYTES) {
      setGlobalError(
        '错误：填报文字总体积超过单次提交上限（256 KB），请精简内容后再提交',
      );
      return;
    }

    setFieldErrors({});
    setGlobalError(null);
    setStep(3);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [
    applyValidationFailuresAndFocus,
    buildCandidatePayload,
    enterpriseType,
    zipItem,
  ]);

  const handleConfirmSubmit = useCallback(async () => {
    if (isSubmittingRef.current || isSubmitting || !isOpen) return;

    const currentKey = idempotencyKeyRef.current;
    const isStaleSubmit = () => idempotencyKeyRef.current !== currentKey;
    let serializedBody: string;

    if (
      lockedRetryRequestRef.current &&
      lockedRetryRequestRef.current.key === currentKey
    ) {
      serializedBody = lockedRetryRequestRef.current.serializedBody;
    } else {
      const candidate = buildCandidatePayload();
      const validated = validateSubmissionPayload(FORM_TEMPLATE, candidate);
      if (!validated.success) {
        applyValidationFailuresAndFocus(validated.fieldErrors);
        return;
      }

      const wirePayload = {
        answers: validated.data.answers,
        files: validated.data.files,
      };
      serializedBody = JSON.stringify(wirePayload);
      const byteLength = new TextEncoder().encode(serializedBody).byteLength;
      if (byteLength > MAX_SUBMIT_PAYLOAD_BYTES) {
        setGlobalError(
          '错误：填报文字总体积超过单次提交上限（256 KB），请返回修改精简文字内容',
        );
        return;
      }
      lockedRetryRequestRef.current = {
        key: currentKey,
        serializedBody,
      };
    }

    const capturedUnitLabel =
      enterpriseType === 'hospital'
        ? hospitalName.trim().replace(/\s+/g, ' ')
        : enterprise.trim().replace(/\s+/g, ' ');
    const capturedRespondentTypeLabel = resolveRespondentTypeLabel(enterpriseType);

    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    submitAbortRef.current?.abort();
    const controller = new AbortController();
    submitAbortRef.current = controller;

    setIsSubmitting(true);
    setGlobalError(null);

    try {
      const res = await fetch(
        `/api/v1/form/${encodeURIComponent(resolvedSlug)}/submit`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': currentKey,
          },
          body: serializedBody,
          signal: controller.signal,
        },
      );

      if (isStaleSubmit() || controller.signal.aborted) {
        return;
      }

      if (res.status === 200 || res.status === 201) {
        const data = (await res.json()) as SubmitReceiptResponse;
        if (isStaleSubmit() || controller.signal.aborted) {
          return;
        }
        let downloadPayload: ReceiptDownloadPayload | null = null;
        try {
          const sent = JSON.parse(serializedBody) as {
            answers?: unknown;
            files?: Array<{ fileId?: string; fieldId?: string }>;
          };
          if (isMedicalSubmissionAnswers(sent.answers)) {
            const answers = sent.answers as MedicalSubmissionAnswers;
            const sentFileId =
              Array.isArray(sent.files) && typeof sent.files[0]?.fileId === 'string'
                ? sent.files[0].fileId
                : '';
            const attachment =
              zipItem &&
              zipItem.status === 'done' &&
              zipItem.fileId &&
              sentFileId &&
              zipItem.fileId === sentFileId
                ? {
                    originalName: zipItem.originalName,
                    sizeBytes: zipItem.sizeBytes,
                  }
                : null;
            downloadPayload = {
              receipt: data.receipt,
              seq: data.seq,
              submittedAt: data.submittedAt,
              answers,
              attachment,
            };
          }
        } catch {
          downloadPayload = null;
        }
        resetAllFormInputs();
        setReceiptMeta({
          receipt: data.receipt,
          seq: data.seq,
          submittedAt: data.submittedAt,
          unitLabel: capturedUnitLabel,
          respondentTypeLabel: capturedRespondentTypeLabel,
          downloadPayload,
        });
        if (
          typeof window !== 'undefined' &&
          typeof window.scrollTo === 'function'
        ) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      let errJson: {
        error?: string;
        message?: string;
        fieldErrors?: Record<string, string>;
      } | null = null;
      try {
        errJson = (await res.json()) as {
          error?: string;
          message?: string;
          fieldErrors?: Record<string, string>;
        };
      } catch {
        errJson = null;
      }

      if (isStaleSubmit() || controller.signal.aborted) {
        return;
      }

      if (
        (res.status === 422 || res.status === 400) &&
        errJson?.fieldErrors &&
        typeof errJson.fieldErrors === 'object' &&
        Object.keys(errJson.fieldErrors).length > 0
      ) {
        rotateIdempotencyKey();
        const normalizedErrors: Record<string, string> = {};
        for (const [k, v] of Object.entries(errJson.fieldErrors)) {
          if (typeof v === 'string') {
            normalizedErrors[k] = ensureErrorPrefix(v);
          }
        }
        setGlobalError(
          ensureErrorPrefix(
            errJson.error ?? errJson.message ?? '部分字段未通过校验，请核对修正',
          ),
        );
        applyValidationFailuresAndFocus(normalizedErrors);
        return;
      }

      if (res.status === 410) {
        setSubmitClosed(true);
        setFormStatus((prev) => (prev ? { ...prev, isOpen: false } : prev));
        setGlobalError(
          ensureErrorPrefix(
            errJson?.error ?? errJson?.message ?? '当前征集已暂停或截止接收提交',
          ),
        );
        return;
      }

      if (res.status === 409) {
        rotateIdempotencyKey();
      }

      setGlobalError(
        ensureErrorPrefix(
          errJson?.error ??
            errJson?.message ??
            `提交未完成（HTTP ${res.status}），当前填写内容已保留，可直接点击确认提交重试`,
        ),
      );
    } catch {
      if (isStaleSubmit() || controller.signal.aborted) {
        return;
      }
      setGlobalError(
        '错误：网络连接中断或服务器未响应，当前填写内容已完整保留，可直接点击确认提交重试',
      );
    } finally {
      const stillActiveSubmit =
        submitAbortRef.current === controller && !controller.signal.aborted;
      if (submitAbortRef.current === controller) {
        submitAbortRef.current = null;
      }
      if (stillActiveSubmit) {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
      }
    }
  }, [
    applyValidationFailuresAndFocus,
    buildCandidatePayload,
    enterprise,
    enterpriseType,
    hospitalName,
    isOpen,
    isSubmitting,
    resetAllFormInputs,
    resolvedSlug,
    rotateIdempotencyKey,
    zipItem,
  ]);

  const handleStepBarClick = useCallback(
    (targetStep: FillStep) => {
      if (isSubmitting || targetStep >= step) return;
      setGlobalError(null);
      setStep(targetStep);
    },
    [isSubmitting, step],
  );

  const handleJumpFromReview = useCallback(
    (targetStep: FillStep, focusKey?: string) => {
      if (isSubmitting) return;
      setGlobalError(null);
      if (focusKey?.startsWith('subforms.0') && subforms[0]?.collapsed) {
        setSubforms((prev) =>
          prev.map((item, i) => (i === 0 ? { ...item, collapsed: false } : item)),
        );
      }
      if (focusKey?.startsWith('demands.0') && demands[0]?.collapsed) {
        setDemands((prev) =>
          prev.map((item, i) => (i === 0 ? { ...item, collapsed: false } : item)),
        );
      }
      setStep(targetStep);
      if (focusKey) {
        scrollAndFocusField(focusKey);
      } else if (
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function'
      ) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [demands, isSubmitting, subforms],
  );

  const handleReceiptReset = useCallback(() => {
    resetAllToBlank();
    void fetchPublicStatus(effectiveSlug);
  }, [effectiveSlug, fetchPublicStatus, resetAllToBlank]);

  const stepItems = useMemo<readonly { step: FillStep; label: string }[]>(
    () => [
      { step: 1, label: '填报信息' },
      {
        step: 2,
        label: enterpriseType === 'hospital' ? '需求信息' : '产品信息',
      },
      { step: 3, label: '核对提交' },
    ],
    [enterpriseType],
  );

  const renderChannelCard = (
    opt: (typeof RESPONDENT_CHANNEL_OPTIONS)[number],
  ) => {
    const selected = enterpriseType === opt.value;
    const titleId = `channel-title-${opt.value}`;
    const descId = `channel-desc-${opt.value}`;

    return (
      <label
        key={opt.value}
        className={`itei-channel-card${selected ? ' is-selected' : ''}${
          !isOpen ? ' is-disabled' : ''
        }`}
      >
        <input
          type="radio"
          name="enterpriseType"
          value={opt.value}
          checked={selected}
          disabled={!isOpen}
          aria-labelledby={titleId}
          aria-describedby={descId}
          onChange={() => handleEnterpriseTypeSelect(opt.value)}
        />
        <span className="itei-channel-card__content">
          <span id={titleId} className="itei-channel-card__title">
            {opt.label}
          </span>
          <span id={descId} className="itei-channel-card__desc">
            {opt.description}
          </span>
        </span>
      </label>
    );
  };

  const activateGuideField = useCallback(
    (guideKey: string, fieldId: string | null, guideTabTarget?: WholeGuideTab) => {
      setActiveGuideKey(guideKey);
      setActiveFieldId(fieldId);
      if (guideTabTarget && enterpriseType === 'whole') {
        setWholeGuideTab(guideTabTarget);
      }
    },
    [enterpriseType],
  );

  const isFieldGuideActive = useCallback(
    (guideKey: string, fieldId: string): boolean => {
      if (activeFieldId) {
        return activeFieldId === fieldId;
      }
      return activeGuideKey === guideKey;
    },
    [activeFieldId, activeGuideKey],
  );

  const syncStickyHeaderVar = useCallback((): number => {
    const stickyTop = measureStickyTopPx();
    const wb = workbenchRef.current;
    if (wb) {
      wb.style.setProperty('--itei-sticky-top', `${stickyTop}px`);
    }
    return stickyTop;
  }, []);

  const alignGuideToActiveField = useCallback(() => {
    syncStickyHeaderVar();
    const wb = workbenchRef.current;
    const aside = guideAsideRef.current;
    const body = guideBodyRef.current;
    if (!wb || !aside) return;

    const resetAsidePosition = () => {
      guideShiftYRef.current = 0;
      aside.style.transform = '';
      if (body) {
        body.style.setProperty('--itei-guide-bottom-spacer', '0px');
        body.scrollTop = 0;
      }
    };

    if (!guideExpandedRef.current || (typeof window !== 'undefined' && window.innerWidth < 860)) {
      resetAsidePosition();
      return;
    }

    const key = activeGuideKeyRef.current;
    if (!key || !body) {
      guideShiftYRef.current = 0;
      aside.style.transform = '';
      if (body) {
        body.style.setProperty('--itei-guide-bottom-spacer', '0px');
      }
      return;
    }

    const targetId = activeFieldIdRef.current;
    let activeFieldEl: HTMLElement | null = null;
    if (targetId) {
      activeFieldEl = wb.querySelector<HTMLElement>(
        `[data-guide-field-id="${targetId}"]`,
      );
      if (!activeFieldEl) {
        const byId = document.getElementById(targetId);
        activeFieldEl = byId?.closest<HTMLElement>('[data-guide-target]') ?? byId;
      }
    }
    if (!activeFieldEl) {
      activeFieldEl = wb.querySelector<HTMLElement>(`[data-guide-target="${key}"]`);
    }
    if (!activeFieldEl) return;

    const controlEl =
      activeFieldEl.querySelector<HTMLElement>('[data-guide-control]') ??
      activeFieldEl;
    const rowEl = aside.querySelector<HTMLElement>(`tr[data-guide-key="${key}"]`);
    if (!rowEl) return;
    const tdEl = rowEl.querySelector<HTMLElement>('td') ?? rowEl;

    const wbRect = wb.getBoundingClientRect();
    const asideRect = aside.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const controlRect = controlEl.getBoundingClientRect();
    const tdRect = tdEl.getBoundingClientRect();

    // Degrade gracefully in JSDOM / non-layout environments
    if (controlRect.height === 0 && tdRect.height === 0 && wbRect.height === 0) {
      resetAsidePosition();
      return;
    }

    const prevShift = guideShiftYRef.current;
    const unshiftedAsideTop = asideRect.top - prevShift;
    const bodyOffsetFromAside = bodyRect.top - asideRect.top;
    const rowOffsetInBody = tdRect.top - bodyRect.top + body.scrollTop;
    const naturalTdTop = unshiftedAsideTop + bodyOffsetFromAside + rowOffsetInBody;
    const delta = controlRect.top - naturalTdTop;

    if (delta >= 0) {
      const maxShift = Math.max(0, wbRect.bottom - unshiftedAsideTop - asideRect.height);
      const nextShift = Math.min(Math.max(0, delta), maxShift);
      guideShiftYRef.current = nextShift;
      aside.style.transform = nextShift > 0.5 ? `translateY(${Math.round(nextShift)}px)` : '';
      body.style.setProperty('--itei-guide-bottom-spacer', '0px');
      body.scrollTop = 0;
    } else {
      guideShiftYRef.current = 0;
      aside.style.transform = '';
      const desiredScrollTop = Math.max(0, -delta);
      const prevSpacerRaw = getComputedStyle(body).getPropertyValue('--itei-guide-bottom-spacer');
      const prevSpacer = Number.parseFloat(prevSpacerRaw) || 0;
      const baseScrollHeight = Math.max(0, body.scrollHeight - prevSpacer);
      const baseMaxScroll = Math.max(0, baseScrollHeight - body.clientHeight);
      const extraSpacer = Math.max(0, Math.ceil(desiredScrollTop - baseMaxScroll));
      body.style.setProperty('--itei-guide-bottom-spacer', `${extraSpacer}px`);
      body.scrollTop = desiredScrollTop;
    }
  }, [syncStickyHeaderVar]);

  const runScrollSpy = useCallback(() => {
    const stickyTop = syncStickyHeaderVar();
    const wb = workbenchRef.current;
    if (!wb) return;
    const mainEl = wb.querySelector<HTMLElement>('.itei-fill-workbench__main');
    if (!mainEl) return;

    const viewportHeight = window.innerHeight || 800;

    // Focus priority: keep currently focused control if still inside visible workspace band
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && mainEl.contains(activeEl)) {
      const focusedField = activeEl.closest<HTMLElement>('[data-guide-target]');
      if (focusedField) {
        const focusedRect = activeEl.getBoundingClientRect();
        const isZeroRect = focusedRect.width === 0 && focusedRect.height === 0;
        const inBand =
          !isZeroRect &&
          focusedRect.bottom >= stickyTop + 24 &&
          focusedRect.top <= viewportHeight - 40;
        if (inBand) {
          const fKey = focusedField.getAttribute('data-guide-target');
          const fId = focusedField.getAttribute('data-guide-field-id');
          const fScope = focusedField.getAttribute('data-guide-scope');
          if (fKey) {
            if (activeGuideKeyRef.current !== fKey) {
              setActiveGuideKey(fKey);
            }
            if (fId && activeFieldIdRef.current !== fId) {
              setActiveFieldId(fId);
            }
            if (enterpriseType === 'whole' && (fScope === 'primary' || fScope === 'subform')) {
              if (wholeGuideTabRef.current !== fScope) {
                setWholeGuideTab(fScope);
              }
            }
          }
          alignGuideToActiveField();
          return;
        }
      }
    }

    // Scroll-spy fallback: pick [data-guide-target] closest to reading focal line
    const targets = Array.from(
      mainEl.querySelectorAll<HTMLElement>('[data-guide-target]'),
    );
    if (targets.length === 0) return;

    const focalY = stickyTop + Math.max(120, (viewportHeight - stickyTop) * 0.32);
    let bestEl: HTMLElement | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const el of targets) {
      const rect = el.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (rect.bottom < stickyTop || rect.top > viewportHeight) continue;
      const center = rect.top + Math.min(rect.height, 140) * 0.5;
      const dist = Math.abs(center - focalY);
      if (dist < bestDist) {
        bestDist = dist;
        bestEl = el;
      }
    }

    if (bestEl) {
      const nextKey = bestEl.getAttribute('data-guide-target');
      const nextFieldId = bestEl.getAttribute('data-guide-field-id');
      const nextScope = bestEl.getAttribute('data-guide-scope');
      if (nextKey && activeGuideKeyRef.current !== nextKey) {
        setActiveGuideKey(nextKey);
      }
      if (nextFieldId && activeFieldIdRef.current !== nextFieldId) {
        setActiveFieldId(nextFieldId);
      }
      if (
        enterpriseType === 'whole' &&
        (nextScope === 'primary' || nextScope === 'subform') &&
        wholeGuideTabRef.current !== nextScope
      ) {
        setWholeGuideTab(nextScope);
      }
    }

    alignGuideToActiveField();
  }, [alignGuideToActiveField, enterpriseType, syncStickyHeaderVar]);

  useEffect(() => {
    if (step !== 2 || receiptMeta !== null) {
      return;
    }

    syncStickyHeaderVar();
    let rafId = 0;
    let rafPending = false;
    const scheduleSpy = () => {
      if (rafPending) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafPending = true;
        const id = window.requestAnimationFrame(() => {
          rafPending = false;
          rafId = 0;
          runScrollSpy();
        });
        if (rafPending) {
          rafId = id;
        }
      } else {
        runScrollSpy();
      }
    };

    window.addEventListener('scroll', scheduleSpy, { passive: true });
    window.addEventListener('resize', scheduleSpy, { passive: true });

    let headerObserver: ResizeObserver | null = null;
    const headerEl = document.querySelector<HTMLElement>('.itei-header-wrap');
    if (headerEl && typeof ResizeObserver !== 'undefined') {
      headerObserver = new ResizeObserver(() => {
        scheduleSpy();
      });
      headerObserver.observe(headerEl);
    }

    return () => {
      window.removeEventListener('scroll', scheduleSpy);
      window.removeEventListener('resize', scheduleSpy);
      if (rafId !== 0 && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (headerObserver) {
        headerObserver.disconnect();
      }
    };
  }, [receiptMeta, runScrollSpy, step, syncStickyHeaderVar]);

  useEffect(() => {
    if (step !== 2 || receiptMeta !== null) return;
    const rafId =
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => alignGuideToActiveField())
        : 0;
    if (rafId === 0) {
      alignGuideToActiveField();
    }
    return () => {
      if (rafId !== 0 && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    activeFieldId,
    activeGuideKey,
    alignGuideToActiveField,
    demands.length,
    enterpriseType,
    guideExpanded,
    receiptMeta,
    step,
    subforms.length,
    wholeGuideTab,
  ]);

  const renderCategoryRadioOptions = (
    domId: string,
    radioName: string,
    options: readonly MedicalCategory[],
    currentValue: MedicalCategory | '',
    onSelect: (cat: MedicalCategory) => void,
    guideFocusMode?: WholeGuideTab,
  ) => (
    <div
      id={domId}
      role="radiogroup"
      tabIndex={-1}
      data-guide-control="true"
      className="itei-radio-stack"
    >
      {options.map((cat) => {
        const checked = currentValue === cat;
        return (
          <label
            key={cat}
            className={`itei-radio-option${checked ? ' is-selected' : ''}${
              !isOpen ? ' is-disabled' : ''
            }`}
          >
            <input
              type="radio"
              name={radioName}
              value={cat}
              checked={checked}
              disabled={!isOpen}
              onFocus={() => activateGuideField('category', domId, guideFocusMode)}
              onClick={() => activateGuideField('category', domId, guideFocusMode)}
              onChange={() => onSelect(cat)}
            />
            <span>{cat}</span>
          </label>
        );
      })}
    </div>
  );

  const renderTechnicalFieldInputs = (
    prefix: string,
    values: TechnicalFields,
    onFieldChange: (key: TechnicalFieldKey, val: string) => void,
    guideTabTarget?: WholeGuideTab,
  ) =>
    TECHNICAL_FIELD_DEFS.map((def) => {
      const errKey = `${prefix}.${def.key}`;
      const domId = errorKeyToDomId(errKey);
      const errMsg = fieldErrors[errKey];
      const isSingleLine = def.key === 'techItem';
      const val = values[def.key];
      const scopeAttr =
        guideTabTarget ?? (enterpriseType === 'part' ? 'part' : 'primary');
      const isActive = isFieldGuideActive(def.key, domId);

      const handleFocus = () =>
        activateGuideField(def.key, domId, guideTabTarget);

      return (
        <div
          key={errKey}
          data-guide-target={def.key}
          data-guide-scope={scopeAttr}
          data-guide-field-id={domId}
          className={`itei-field${errMsg ? ' itei-field--error' : ''}${
            isActive ? ' itei-field--guide-active' : ''
          }`}
          onClick={handleFocus}
        >
          <div className="itei-field__label-row">
            <label htmlFor={domId} className="itei-field__label">
              {def.required ? (
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
              ) : null}
              {def.label}
              {def.uiLabelSuffix ? (
                <span className="itei-field__label-suffix">{def.uiLabelSuffix}</span>
              ) : null}
            </label>
            {renderCharCounter(val, def.maxLength)}
          </div>
          {def.requirementNote ? (
            <p className="itei-field__note">{def.requirementNote}</p>
          ) : null}
          <ScriptField
            id={domId}
            label={def.label}
            value={val}
            ranges={scripts[errKey]}
            rows={isSingleLine ? 1 : 4}
            placeholder={def.placeholder}
            disabled={!isOpen}
            onFocus={handleFocus}
            onChange={(text, ranges) => {
              updateScripts(errKey, ranges);
              onFieldChange(def.key, text);
            }}
          />
          {errMsg ? (
            <p role="alert" className="itei-field__error">
              {errMsg}
            </p>
          ) : null}
        </div>
      );
    });

  const renderHospitalDemandInputs = (item: UiHospitalDemand, idx: number) => {
    const rowPrefix = `demands.${idx}`;
    const isNotEquipped = item.currentOrigin === '暂未配置';

    return HOSPITAL_DEMAND_FIELD_DEFS.map((def) => {
      // Q8: 选择“暂未配置”时彻底隐藏“品牌及装机年份”（提交载荷中自动归一化为空字符串）
      if (def.key === 'brandAndYear' && isNotEquipped) {
        return null;
      }

      const errKey = `${rowPrefix}.${def.key}`;
      const domId = errorKeyToDomId(errKey);
      const errMsg = fieldErrors[errKey];
      const isRequired = !(def.optionalWhenNotEquipped && isNotEquipped);
      const optionalInlineSuffix =
        def.key === 'existingProblems' && isNotEquipped ? '（选填）' : '';
      const isActive = isFieldGuideActive(def.key, domId);
      const handleFocus = () => activateGuideField(def.key, domId);

      if (def.control === 'radio') {
        const radioOptions =
          def.key === 'currentOrigin'
            ? HOSPITAL_EQUIPMENT_ORIGIN_OPTIONS
            : HOSPITAL_TRIAL_WILLINGNESS_OPTIONS;
        const currentVal = item[def.key];

        return (
          <div
            key={errKey}
            data-guide-target={def.key}
            data-guide-scope="hospital"
            data-guide-field-id={domId}
            className={`itei-field${errMsg ? ' itei-field--error' : ''}${
              isActive ? ' itei-field--guide-active' : ''
            }`}
            onClick={handleFocus}
          >
            <span className="itei-field__label">
              <span className="itei-field__req" aria-hidden="true">
                *
              </span>
              {def.label}
            </span>
            <div
              id={domId}
              data-guide-control="true"
              tabIndex={-1}
              onFocus={handleFocus}
            >
              <Radio.Group
                value={currentVal || undefined}
                disabled={!isOpen}
                onChange={(e) =>
                  handleDemandFieldChange(
                    idx,
                    item.uiId,
                    def.key,
                    String(e.target.value),
                  )
                }
              >
                {radioOptions.map((opt) => (
                  <Radio key={opt.value} value={opt.value}>
                    {opt.label}
                  </Radio>
                ))}
              </Radio.Group>
            </div>
            {errMsg ? (
              <p role="alert" className="itei-field__error">
                {errMsg}
              </p>
            ) : null}
          </div>
        );
      }

      const strVal = String(item[def.key] ?? '');

      return (
        <div
          key={errKey}
          data-guide-target={def.key}
          data-guide-scope="hospital"
          data-guide-field-id={domId}
          className={`itei-field${errMsg ? ' itei-field--error' : ''}${
            isActive ? ' itei-field--guide-active' : ''
          }`}
          onClick={handleFocus}
        >
          <div className="itei-field__label-row">
            <label htmlFor={domId} className="itei-field__label">
              {isRequired ? (
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
              ) : null}
              {def.label}
              {optionalInlineSuffix ? (
                <span className="itei-field__label-suffix">
                  {optionalInlineSuffix}
                </span>
              ) : null}
            </label>
            {renderCharCounter(strVal, def.maxLength)}
          </div>
          {def.requirementNote ? (
            <p className="itei-field__note">{def.requirementNote}</p>
          ) : null}
          <ScriptField
            id={domId}
            label={def.label}
            value={strVal}
            ranges={scripts[errKey]}
            rows={def.control === 'text' ? 1 : def.key === 'futureRequirements' ? 4 : 3}
            placeholder={def.placeholder}
            disabled={!isOpen}
            onFocus={handleFocus}
            onChange={(text, ranges) => {
              updateScripts(errKey, ranges);
              handleDemandFieldChange(idx, item.uiId, def.key, text);
            }}
          />
          {errMsg ? (
            <p role="alert" className="itei-field__error">
              {errMsg}
            </p>
          ) : null}
        </div>
      );
    });
  };

  const renderGuideRowLabel = (label: string, isFocused: boolean) => (
    <>
      {isFocused ? (
        <span className="itei-guide-active-badge">当前对应示例</span>
      ) : null}
      <span style={{ display: 'block' }}>{label}</span>
    </>
  );

  const renderGuideAside = () => {
    const tableClassName = activeGuideKey
      ? 'itei-guide-table itei-guide-table--has-active'
      : 'itei-guide-table';

    return (
      <aside
        ref={guideAsideRef}
        className="itei-guide-aside"
        aria-label="填写参考示例"
      >
        <div className="itei-guide-aside__head">
          <h3 className="itei-guide-aside__title">填写参考示例</h3>
          <Button
            onClick={() => setGuideExpanded((prev) => !prev)}
          >
            {guideExpanded ? '收起示例' : '展开填写参考示例'}
          </Button>
        </div>

        {guideExpanded ? (
          <div ref={guideBodyRef} className="itei-guide-aside__body">
            <p className="itei-guide-aside__caption">
              以下为格式示意，请结合实际数据填写。
            </p>

            {enterpriseType === 'hospital' ? (
              <table className={tableClassName}>
                <tbody>
                  {HOSPITAL_DEMAND_FIELD_DEFS.map((def) => {
                    const isFocused = activeGuideKey === def.key;
                    return (
                      <tr
                        key={def.key}
                        data-guide-key={def.key}
                        className={isFocused ? 'is-focused' : undefined}
                      >
                        <th scope="row">{renderGuideRowLabel(def.label, isFocused)}</th>
                        <td>{FILL_GUIDE_EXAMPLES.hospital.demandExample[def.key]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : enterpriseType === 'part' ? (
              <table className={tableClassName}>
                <tbody>
                  <tr
                    data-guide-key="productName"
                    className={activeGuideKey === 'productName' ? 'is-focused' : undefined}
                  >
                    <th scope="row">
                      {renderGuideRowLabel('产品名称', activeGuideKey === 'productName')}
                    </th>
                    <td>{FILL_GUIDE_EXAMPLES.part.productNameExample}</td>
                  </tr>
                  <tr
                    data-guide-key="category"
                    className={activeGuideKey === 'category' ? 'is-focused' : undefined}
                  >
                    <th scope="row">
                      {renderGuideRowLabel('所属环节', activeGuideKey === 'category')}
                    </th>
                    <td>{FILL_GUIDE_EXAMPLES.part.primaryExample.categoryLabel}</td>
                  </tr>
                  <tr
                    data-guide-key="supportingMachine"
                    className={
                      activeGuideKey === 'supportingMachine' ? 'is-focused' : undefined
                    }
                  >
                    <th scope="row">
                      {renderGuideRowLabel(
                        '配套整机',
                        activeGuideKey === 'supportingMachine',
                      )}
                    </th>
                    <td>{FILL_GUIDE_EXAMPLES.part.supportingMachineExample}</td>
                  </tr>
                  {TECHNICAL_FIELD_DEFS.map((def) => {
                    const sampleVal =
                      FILL_GUIDE_EXAMPLES.part.primaryExample.fields[def.key];
                    if (!sampleVal) return null;
                    const isFocused = activeGuideKey === def.key;
                    return (
                      <tr
                        key={def.key}
                        data-guide-key={def.key}
                        className={isFocused ? 'is-focused' : undefined}
                      >
                        <th scope="row">{renderGuideRowLabel(def.label, isFocused)}</th>
                        <td>{sampleVal}</td>
                      </tr>
                    );
                  })}
                  {FILL_GUIDE_EXAMPLES.part.evidenceZipExample ? (
                    <tr
                      data-guide-key="evidenceZip"
                      className={activeGuideKey === 'evidenceZip' ? 'is-focused' : undefined}
                    >
                      <th scope="row">
                        {renderGuideRowLabel(
                          '证明材料压缩包（选填）',
                          activeGuideKey === 'evidenceZip',
                        )}
                      </th>
                      <td>{FILL_GUIDE_EXAMPLES.part.evidenceZipExample}</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    type={wholeGuideTab === 'primary' ? 'primary' : 'default'}
                    onClick={() => setWholeGuideTab('primary')}
                    style={{ flex: 1 }}
                  >
                    整机示例
                  </Button>
                  <Button
                    type={wholeGuideTab === 'subform' ? 'primary' : 'default'}
                    onClick={() => setWholeGuideTab('subform')}
                    style={{ flex: 1 }}
                  >
                    配套部件示例
                  </Button>
                </div>

                {wholeGuideTab === 'primary' ? (
                  <table className={tableClassName}>
                    <tbody>
                      <tr
                        data-guide-key="productName"
                        className={
                          activeGuideKey === 'productName' ? 'is-focused' : undefined
                        }
                      >
                        <th scope="row">
                          {renderGuideRowLabel(
                            '产品名称',
                            activeGuideKey === 'productName',
                          )}
                        </th>
                        <td>{FILL_GUIDE_EXAMPLES.whole.productNameExample}</td>
                      </tr>
                      <tr
                        data-guide-key="productType"
                        className={
                          activeGuideKey === 'productType' ? 'is-focused' : undefined
                        }
                      >
                        <th scope="row">
                          {renderGuideRowLabel(
                            '产品类型',
                            activeGuideKey === 'productType',
                          )}
                        </th>
                        <td>{FILL_GUIDE_EXAMPLES.whole.productTypeExample}</td>
                      </tr>
                      {TECHNICAL_FIELD_DEFS.map((def) => {
                        const sampleVal =
                          FILL_GUIDE_EXAMPLES.whole.primaryExample.fields[def.key];
                        if (!sampleVal) return null;
                        const isFocused = activeGuideKey === def.key;
                        return (
                          <tr
                            key={def.key}
                            data-guide-key={def.key}
                            className={isFocused ? 'is-focused' : undefined}
                          >
                            <th scope="row">
                              {renderGuideRowLabel(def.label, isFocused)}
                            </th>
                            <td>{sampleVal}</td>
                          </tr>
                        );
                      })}
                      {FILL_GUIDE_EXAMPLES.whole.evidenceZipExample ? (
                        <tr
                          data-guide-key="evidenceZip"
                          className={
                            activeGuideKey === 'evidenceZip' ? 'is-focused' : undefined
                          }
                        >
                          <th scope="row">
                            {renderGuideRowLabel(
                              '证明材料压缩包（选填）',
                              activeGuideKey === 'evidenceZip',
                            )}
                          </th>
                          <td>{FILL_GUIDE_EXAMPLES.whole.evidenceZipExample}</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                ) : (
                  <table className={tableClassName}>
                    <tbody>
                      <tr
                        data-guide-key="category"
                        className={
                          activeGuideKey === 'category' ? 'is-focused' : undefined
                        }
                      >
                        <th scope="row">
                          {renderGuideRowLabel(
                            '所属环节',
                            activeGuideKey === 'category',
                          )}
                        </th>
                        <td>
                          {FILL_GUIDE_EXAMPLES.whole.subformExamples?.[0]?.categoryLabel}
                        </td>
                      </tr>
                      {TECHNICAL_FIELD_DEFS.map((def) => {
                        const sampleVal =
                          FILL_GUIDE_EXAMPLES.whole.subformExamples?.[0]?.fields[
                            def.key
                          ];
                        if (!sampleVal) return null;
                        const isFocused = activeGuideKey === def.key;
                        return (
                          <tr
                            key={def.key}
                            data-guide-key={def.key}
                            className={isFocused ? 'is-focused' : undefined}
                          >
                            <th scope="row">
                              {renderGuideRowLabel(def.label, isFocused)}
                            </th>
                            <td>{sampleVal}</td>
                          </tr>
                        );
                      })}
                      {FILL_GUIDE_EXAMPLES.whole.evidenceZipExample ? (
                        <tr
                          data-guide-key="evidenceZip"
                          className={
                            activeGuideKey === 'evidenceZip' ? 'is-focused' : undefined
                          }
                        >
                          <th scope="row">
                            {renderGuideRowLabel(
                              '证明材料压缩包（选填）',
                              activeGuideKey === 'evidenceZip',
                            )}
                          </th>
                          <td>{FILL_GUIDE_EXAMPLES.whole.evidenceZipExample}</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                )}
              </>
            )}
            <div className="itei-guide-aside__scroll-spacer" aria-hidden="true" />
          </div>
        ) : null}
      </aside>
    );
  };

  const renderTechnicalReviewRows = (values: TechnicalFields, prefix: string) =>
    TECHNICAL_FIELD_DEFS.map((def) => {
      const val = values[def.key].trim();
      if (!def.required && val.length === 0) {
        return (
          <tr key={def.key}>
            <th scope="row">{def.label}</th>
            <td style={{ color: 'var(--ink-muted)' }}>未填写</td>
          </tr>
        );
      }
      return (
        <tr key={def.key}>
          <th scope="row">{def.label}</th>
          <td>{scriptText(values[def.key], scripts[prefix + '.' + def.key])}</td>
        </tr>
      );
    });

  const renderHospitalDemandReviewRows = (item: UiHospitalDemand, index: number) => {
    const isNotEquipped = item.currentOrigin === '暂未配置';
    return HOSPITAL_DEMAND_FIELD_DEFS.map((def) => {
      if (def.key === 'brandAndYear' && isNotEquipped) {
        return null;
      }
      const val = String(item[def.key] ?? '').trim();
      return (
        <tr key={def.key}>
          <th scope="row">{def.label}</th>
          <td>
            {val.length > 0 ? (
              scriptText(item[def.key], scripts['demands.' + index + '.' + def.key])
            ) : (
              <span style={{ color: 'var(--ink-muted)' }}>未填写</span>
            )}
          </td>
        </tr>
      );
    });
  };

  const stepBarNode =
    receiptMeta === null ? (
      <nav className="itei-step-bar" aria-label="填报流程步骤">
        {stepItems.map((item) => {
          const isActive = step === item.step;
          const isCompletedPrior = item.step < step;
          const classNames = ['itei-step-bar__item'];
          if (isActive) classNames.push('is-active');
          if (isCompletedPrior) classNames.push('is-done');

          return (
            <button
              key={item.step}
              type="button"
              className={classNames.join(' ')}
              aria-current={isActive ? 'step' : undefined}
              disabled={!isCompletedPrior || isSubmitting}
              onClick={() => handleStepBarClick(item.step)}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    ) : undefined;

  const hasOperationalNotices =
    receiptMeta === null &&
    (Boolean(statusError) ||
      submitClosed ||
      (formStatus !== null && !formStatus.isOpen) ||
      noticeText.length > 0 ||
      Boolean(globalError));

  const noticeStackNode = hasOperationalNotices ? (
    <div className="itei-notice-stack">
      {statusError ? (
        <div role="alert" className="itei-notice-bar itei-notice-bar--error">
          <span>{statusError}</span>
        </div>
      ) : null}
      {submitClosed || (formStatus !== null && !formStatus.isOpen) ? (
        <div role="status" className="itei-notice-bar itei-notice-bar--warning">
          <span>当前征集已截止或暂停接收填报提交。</span>
        </div>
      ) : null}
      {noticeText.length > 0 ? (
        <div role="note" className="itei-notice-bar">
          <span>{noticeText}</span>
        </div>
      ) : null}
      {globalError ? (
        <div role="alert" className="itei-notice-bar itei-notice-bar--error">
          <span>{globalError}</span>
        </div>
      ) : null}
    </div>
  ) : undefined;

  const confirmedZipForReview =
    enterpriseType !== 'hospital' &&
    zipItem &&
    zipItem.status === 'done' &&
    zipItem.fileId
      ? zipItem
      : null;

  const switchModalSummary = useMemo(() => {
    if (!pendingTypeSwitch) return '';
    if (pendingTypeSwitch === 'hospital') {
      return '切换为医疗机构（医院侧需求调研）将清空当前已填写的企业产品征集信息与已选附件。';
    }
    if (enterpriseType === 'hospital') {
      return `切换为${resolveRespondentTypeLabel(pendingTypeSwitch)}（企业侧产品征集）将清空当前已填写的医疗机构专家信息与装备攻关需求。`;
    }
    if (pendingTypeSwitch === 'part') {
      return '切换为零部件企业将清除已填写的产品类型、整机技术指标及配套部件内容；企业信息、产品名称与已上传的证明材料压缩包将保留。';
    }
    return '切换为整机企业将清除已填写的所属环节、配套整机及零部件技术指标内容；企业信息、产品名称与已上传的证明材料压缩包将保留。';
  }, [enterpriseType, pendingTypeSwitch]);

  const headerTitle = resolveHeaderTitle(
    enterpriseType,
    step,
    urlPresetSide,
    receiptMeta !== null,
  );

  return (
    <AppShell
      title={headerTitle}
      variant="form"
      headerActions={<a className="itei-header-btn" href="/login" target="_blank" rel="noopener noreferrer">管理后台</a>}
      wide={receiptMeta === null && step === 2}
      subHeader={stepBarNode}
      notice={noticeStackNode}
    >
      {receiptMeta !== null ? (
        <ReceiptView
          receipt={receiptMeta.receipt}
          seq={receiptMeta.seq}
          submittedAt={receiptMeta.submittedAt}
          unitLabel={receiptMeta.unitLabel}
          respondentTypeLabel={receiptMeta.respondentTypeLabel}
          downloadPayload={receiptMeta.downloadPayload}
          onReset={handleReceiptReset}
        />
      ) : step === 1 ? (
        <div>
          <section className="itei-form-section" aria-label="填报信息">
            <div
              className={`itei-field${
                fieldErrors.enterpriseType ? ' itei-field--error' : ''
              }`}
            >
              {!rolePickerExpanded && enterpriseType !== '' ? (
                <div className="itei-role-summary-bar">
                  <span>
                    当前填报主体：
                    <strong>{resolveRespondentTypeLabel(enterpriseType)}</strong>
                  </span>
                  <Button onClick={() => setRolePickerExpanded(true)}>
                    切换填报主体
                  </Button>
                </div>
              ) : (
                <>
                  <span className="itei-field__label">
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    请选择填报主体
                  </span>

                  <div
                    id="field-enterpriseType"
                    role="radiogroup"
                    aria-label="填报主体"
                    tabIndex={-1}
                    className="itei-role-grid"
                  >
                    {RESPONDENT_CHANNEL_OPTIONS.map(renderChannelCard)}
                  </div>
                </>
              )}

              {fieldErrors.enterpriseType ? (
                <p role="alert" className="itei-field__error">
                  {fieldErrors.enterpriseType}
                </p>
              ) : null}
            </div>

            {enterpriseType !== '' ? (
              <TemplateDownloadBar side={enterpriseType} />
            ) : null}

            {enterpriseType === '' ? null : enterpriseType === 'hospital' ? (
              <>
                <div
                  className={`itei-field${
                    fieldErrors.hospitalName ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label
                      htmlFor="field-hospitalName"
                      className="itei-field__label"
                    >
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      所在单位
                    </label>
                    {renderCharCounter(hospitalName, MAX_HOSPITAL_NAME_LENGTH)}
                  </div>
                  <input
                    id="field-hospitalName"
                    type="text"
                    value={hospitalName}
                    placeholder="请输入医院或医疗机构全称"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setHospitalName(e.target.value);
                      clearSingleFieldError('hospitalName');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.hospitalName ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.hospitalName}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.department ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label
                      htmlFor="field-department"
                      className="itei-field__label"
                    >
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      临床科室
                    </label>
                    {renderCharCounter(department, MAX_HOSPITAL_DEPARTMENT_LENGTH)}
                  </div>
                  <input
                    id="field-department"
                    type="text"
                    value={department}
                    placeholder="请输入临床科室名称，如放射科、心血管内科"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setDepartment(e.target.value);
                      clearSingleFieldError('department');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.department ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.department}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.expertName ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label
                      htmlFor="field-expertName"
                      className="itei-field__label"
                    >
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      专家姓名
                    </label>
                    {renderCharCounter(expertName, MAX_HOSPITAL_EXPERT_NAME_LENGTH)}
                  </div>
                  <input
                    id="field-expertName"
                    type="text"
                    value={expertName}
                    placeholder="请输入填报专家姓名"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setExpertName(e.target.value);
                      clearSingleFieldError('expertName');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.expertName ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.expertName}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.title ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label htmlFor="field-title" className="itei-field__label">
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      职务职称
                    </label>
                    {renderCharCounter(title, MAX_HOSPITAL_TITLE_LENGTH)}
                  </div>
                  <input
                    id="field-title"
                    type="text"
                    value={title}
                    placeholder="请输入职务及职称，如科主任 / 主任医师"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      clearSingleFieldError('title');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.title ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.title}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.phone ? ' itei-field--error' : ''
                  }`}
                >
                  <label htmlFor="field-phone" className="itei-field__label">
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    联系电话
                  </label>
                  <input
                    id="field-phone"
                    type="tel"
                    value={phone}
                    maxLength={24}
                    placeholder="请输入 11 位手机号或区号-固定电话"
                    disabled={!isOpen}
                    onChange={(e) => handlePhoneInput(e.target.value)}
                  />
                  {fieldErrors.phone ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.phone}
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div
                  className={`itei-field${
                    fieldErrors.enterprise ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label
                      htmlFor="field-enterprise"
                      className="itei-field__label"
                    >
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      企业名称
                    </label>
                    {renderCharCounter(enterprise, MAX_ENTERPRISE_NAME_LENGTH)}
                  </div>
                  <input
                    id="field-enterprise"
                    type="text"
                    value={enterprise}
                    placeholder="请输入企业法定全称"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setEnterprise(e.target.value);
                      clearSingleFieldError('enterprise');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.enterprise ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.enterprise}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.contactName ? ' itei-field--error' : ''
                  }`}
                >
                  <div className="itei-field__label-row">
                    <label
                      htmlFor="field-contactName"
                      className="itei-field__label"
                    >
                      <span className="itei-field__req" aria-hidden="true">
                        *
                      </span>
                      填报人姓名
                    </label>
                    {renderCharCounter(contactName, MAX_CONTACT_NAME_LENGTH)}
                  </div>
                  <input
                    id="field-contactName"
                    type="text"
                    value={contactName}
                    placeholder="请输入填报联系人姓名"
                    disabled={!isOpen}
                    onChange={(e) => {
                      setContactName(e.target.value);
                      clearSingleFieldError('contactName');
                      rotateIdempotencyKey();
                    }}
                  />
                  {fieldErrors.contactName ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.contactName}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.phone ? ' itei-field--error' : ''
                  }`}
                >
                  <label htmlFor="field-phone" className="itei-field__label">
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    联系电话（11 位手机号）
                  </label>
                  <input
                    id="field-phone"
                    type="tel"
                    inputMode="numeric"
                    value={phone}
                    maxLength={11}
                    placeholder="请输入 11 位手机号码"
                    disabled={!isOpen}
                    onChange={(e) => handlePhoneInput(e.target.value)}
                  />
                  {fieldErrors.phone ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.phone}
                    </p>
                  ) : null}
                </div>
              </>
            )}
          </section>

          {enterpriseType !== '' ? (
            <div className="itei-step-actions itei-step-actions--end">
              <Button
                type="primary"
                size="large"
                disabled={!isOpen}
                onClick={handleStep1Next}
              >
                下一步
              </Button>
            </div>
          ) : null}
        </div>
      ) : step === 2 ? (
        <div
          ref={workbenchRef}
          className={
            guideExpanded
              ? 'itei-fill-workbench itei-fill-workbench--expanded'
              : 'itei-fill-workbench'
          }
        >
          <div className="itei-fill-workbench__main">
            {enterpriseType === 'hospital' ? (
              <>
                <section className="itei-form-section" aria-label="需求信息">
                  <div className="itei-form-section__header">
                    <h2 className="itei-form-section__title">
                      临床高端医疗装备需求调研
                    </h2>
                  </div>
                  <TemplateDownloadBar side="hospital" />

                  <div className="itei-subforms">
                    {demands.map((item, idx) => {
                      const rowPrefix = `demands.${idx}`;
                      const hasRowError = Object.keys(fieldErrors).some(
                        (k) => k === rowPrefix || k.startsWith(`${rowPrefix}.`),
                      );

                      return (
                        <div
                          key={item.uiId}
                          className={`itei-subform-card${
                            hasRowError ? ' itei-subform-card--error' : ''
                          }`}
                        >
                          <div className="itei-subform-card__head">
                            <h3 className="itei-subform-card__title">
                              {formatHospitalDemandCardTitle(item, idx, scripts['demands.' + idx + '.equipmentName'])}
                            </h3>
                            <div className="itei-subform-card__actions">
                              <button
                                type="button"
                                onClick={() =>
                                  handleToggleDemandCollapse(item.uiId)
                                }
                              >
                                {item.collapsed ? '编辑' : '收起'}
                              </button>
                              {demands.length > 1 ? (
                                <button
                                  type="button"
                                  data-danger="true"
                                  className="itei-subform-btn--danger"
                                  disabled={!isOpen}
                                  onClick={() => handleRequestDeleteDemand(item)}
                                >
                                  删除
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {!item.collapsed ? (
                            <div className="itei-subform-card__body">
                              {renderHospitalDemandInputs(item, idx)}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  <div id="field-demands" tabIndex={-1}>
                    <Button
                      onClick={handleAddDemand}
                      disabled={
                        !isOpen || demands.length >= MAX_HOSPITAL_DEMANDS_COUNT
                      }
                    >
                      添加攻关装备
                    </Button>
                    {fieldErrors.demands ? (
                      <p role="alert" className="itei-field__error">
                        {fieldErrors.demands}
                      </p>
                    ) : null}
                  </div>
                </section>

                <div className="itei-step-actions">
                  <Button
                    size="large"
                    onClick={() => {
                      setGlobalError(null);
                      setStep(1);
                    }}
                  >
                    上一步
                  </Button>
                  <Button
                    type="primary"
                    size="large"
                    disabled={!isOpen}
                    onClick={handleProceedToReview}
                  >
                    核对信息
                  </Button>
                </div>
              </>
            ) : (
              <>
                <section className="itei-form-section" aria-label="产品信息">
                  <div className="itei-form-section__header">
                    <h2 className="itei-form-section__title">
                      {enterpriseType === 'part'
                        ? '零部件产品信息'
                        : '整机产品信息'}
                    </h2>
                  </div>
                  <TemplateDownloadBar
                    side={enterpriseType === 'part' ? 'part' : 'whole'}
                  />

                  <div
                    data-guide-target="productName"
                    data-guide-scope={enterpriseType === 'part' ? 'part' : 'primary'}
                    data-guide-field-id="field-productName"
                    className={`itei-field${
                      fieldErrors.productName ? ' itei-field--error' : ''
                    }${
                      isFieldGuideActive('productName', 'field-productName')
                        ? ' itei-field--guide-active'
                        : ''
                    }`}
                    onClick={() =>
                      activateGuideField(
                        'productName',
                        'field-productName',
                        enterpriseType === 'whole' ? 'primary' : undefined,
                      )
                    }
                  >
                    <div className="itei-field__label-row">
                      <label
                        htmlFor="field-productName"
                        className="itei-field__label"
                      >
                        <span className="itei-field__req" aria-hidden="true">
                          *
                        </span>
                        产品名称
                      </label>
                      {renderCharCounter(productName, MAX_PRODUCT_NAME_LENGTH)}
                    </div>
                    <ScriptField
                      id="field-productName"
                      label="产品名称"
                      ranges={scripts.productName}
                      value={productName}
                      placeholder={
                        enterpriseType === 'part'
                          ? '例：DSA数字平板探测器'
                          : '例：血管造影X射线机'
                      }
                      disabled={!isOpen}
                      onFocus={() =>
                        activateGuideField(
                          'productName',
                          'field-productName',
                          enterpriseType === 'whole' ? 'primary' : undefined,
                        )
                      }
                      onChange={(text, ranges) => {
                        updateScripts('productName', ranges);
                        setProductName(text);
                        clearSingleFieldError('productName');
                        rotateIdempotencyKey();
                      }}
                    />
                    {fieldErrors.productName ? (
                      <p role="alert" className="itei-field__error">
                        {fieldErrors.productName}
                      </p>
                    ) : null}
                  </div>

                  {enterpriseType === 'whole' ? (
                    <>
                      <div
                        data-guide-target="productType"
                        data-guide-scope="primary"
                        data-guide-field-id="field-productType"
                        className={`itei-field${
                          fieldErrors.productType ? ' itei-field--error' : ''
                        }${
                          isFieldGuideActive('productType', 'field-productType')
                            ? ' itei-field--guide-active'
                            : ''
                        }`}
                        onClick={() =>
                          activateGuideField('productType', 'field-productType', 'primary')
                        }
                      >
                        <span className="itei-field__label">
                          <span className="itei-field__req" aria-hidden="true">
                            *
                          </span>
                          产品类型
                        </span>
                        <div
                          id="field-productType"
                          data-guide-control="true"
                          tabIndex={-1}
                          onFocus={() =>
                            activateGuideField('productType', 'field-productType', 'primary')
                          }
                        >
                          <Radio.Group
                            value={productType || undefined}
                            disabled={!isOpen}
                            onChange={(e) => {
                              setProductType(e.target.value as ProductType);
                              clearSingleFieldError('productType');
                              rotateIdempotencyKey();
                            }}
                          >
                            {PRODUCT_TYPE_OPTIONS.map((opt) => (
                              <Radio key={opt.value} value={opt.value}>
                                {opt.label}
                              </Radio>
                            ))}
                          </Radio.Group>
                        </div>
                        {fieldErrors.productType ? (
                          <p role="alert" className="itei-field__error">
                            {fieldErrors.productType}
                          </p>
                        ) : null}
                      </div>

                      {renderTechnicalFieldInputs(
                        'whole',
                        wholeFields,
                        handleWholeTechFieldChange,
                        'primary',
                      )}
                    </>
                  ) : (
                    <>
                      <div
                        data-guide-target="category"
                        data-guide-scope="part"
                        data-guide-field-id="field-category"
                        className={`itei-field${
                          fieldErrors.category ? ' itei-field--error' : ''
                        }${
                          isFieldGuideActive('category', 'field-category')
                            ? ' itei-field--guide-active'
                            : ''
                        }`}
                        onClick={() => activateGuideField('category', 'field-category')}
                      >
                        <span className="itei-field__label">
                          <span className="itei-field__req" aria-hidden="true">
                            *
                          </span>
                          所属环节
                        </span>
                        {renderCategoryRadioOptions(
                          'field-category',
                          'partCategory',
                          PART_CATEGORIES,
                          partCategory,
                          (cat) => {
                            setPartCategory(cat);
                            clearSingleFieldError('category');
                            rotateIdempotencyKey();
                          },
                        )}
                        {fieldErrors.category ? (
                          <p role="alert" className="itei-field__error">
                            {fieldErrors.category}
                          </p>
                        ) : null}
                      </div>

                      <div
                        data-guide-target="supportingMachine"
                        data-guide-scope="part"
                        data-guide-field-id="field-supportingMachine"
                        className={`itei-field${
                          fieldErrors.supportingMachine ? ' itei-field--error' : ''
                        }${
                          isFieldGuideActive(
                            'supportingMachine',
                            'field-supportingMachine',
                          )
                            ? ' itei-field--guide-active'
                            : ''
                        }`}
                        onClick={() =>
                          activateGuideField(
                            'supportingMachine',
                            'field-supportingMachine',
                          )
                        }
                      >
                        <div className="itei-field__label-row">
                          <label
                            htmlFor="field-supportingMachine"
                            className="itei-field__label"
                          >
                            <span className="itei-field__req" aria-hidden="true">
                              *
                            </span>
                            配套整机
                          </label>
                          {renderCharCounter(
                            supportingMachine,
                            MAX_SUPPORTING_MACHINE_LENGTH,
                          )}
                        </div>
                        <ScriptField
                          id="field-supportingMachine"
                          label="配套整机"
                          ranges={scripts.supportingMachine}
                          rows={2}
                          value={supportingMachine}
                          placeholder="例：双C形臂血管造影X射线机、超高端256排螺旋CT（可填写整机名称、型号或整机企业）"
                          disabled={!isOpen}
                          onFocus={() =>
                            activateGuideField(
                              'supportingMachine',
                              'field-supportingMachine',
                            )
                          }
                          onChange={(text, ranges) => {
                            updateScripts('supportingMachine', ranges);
                            setSupportingMachine(text);
                            clearSingleFieldError('supportingMachine');
                            rotateIdempotencyKey();
                          }}
                        />
                        {fieldErrors.supportingMachine ? (
                          <p role="alert" className="itei-field__error">
                            {fieldErrors.supportingMachine}
                          </p>
                        ) : null}
                      </div>

                      {renderTechnicalFieldInputs(
                        'part',
                        partFields,
                        handlePartTechFieldChange,
                      )}
                    </>
                  )}
                </section>

                {enterpriseType === 'whole' ? (
                  <section className="itei-form-section" aria-label="配套部件">
                    {subforms.length > 0 ? (
                      <div className="itei-subforms">
                        {subforms.map((sub, idx) => {
                          const rowPrefix = `subforms.${idx}`;
                          const hasRowError = Object.keys(fieldErrors).some(
                            (k) => k === rowPrefix || k.startsWith(`${rowPrefix}.`),
                          );
                          const catErrKey = `${rowPrefix}.category`;
                          const catDomId = errorKeyToDomId(catErrKey);
                          const catErr = fieldErrors[catErrKey];

                          return (
                            <div
                              key={sub.uiId}
                              className={`itei-subform-card${
                                hasRowError ? ' itei-subform-card--error' : ''
                              }`}
                            >
                              <div className="itei-subform-card__head">
                                <h3 className="itei-subform-card__title">
                                  {formatSubformCardTitle(sub, idx, scripts['subforms.' + idx + '.techItem'])}
                                </h3>
                                <div className="itei-subform-card__actions">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleSubformCollapse(sub.uiId)
                                    }
                                  >
                                    {sub.collapsed ? '编辑' : '收起'}
                                  </button>
                                  <button
                                    type="button"
                                    data-danger="true"
                                    className="itei-subform-btn--danger"
                                    disabled={!isOpen}
                                    onClick={() => handleRequestDeleteSubform(sub)}
                                  >
                                    删除
                                  </button>
                                </div>
                              </div>

                              {!sub.collapsed ? (
                                <div className="itei-subform-card__body">
                                  <div
                                    data-guide-target="category"
                                    data-guide-scope="subform"
                                    data-guide-field-id={catDomId}
                                    className={`itei-field${
                                      catErr ? ' itei-field--error' : ''
                                    }${
                                      isFieldGuideActive('category', catDomId)
                                        ? ' itei-field--guide-active'
                                        : ''
                                    }`}
                                    onClick={() =>
                                      activateGuideField('category', catDomId, 'subform')
                                    }
                                  >
                                    <span className="itei-field__label">
                                      <span
                                        className="itei-field__req"
                                        aria-hidden="true"
                                      >
                                        *
                                      </span>
                                      所属环节
                                    </span>
                                    {renderCategoryRadioOptions(
                                      catDomId,
                                      `subformCategory-${sub.uiId}`,
                                      WHOLE_SUBFORM_CATEGORIES,
                                      sub.category,
                                      (cat) =>
                                        handleSubformCategoryChange(
                                          idx,
                                          sub.uiId,
                                          cat,
                                        ),
                                      'subform',
                                    )}
                                    {catErr ? (
                                      <p role="alert" className="itei-field__error">
                                        {catErr}
                                      </p>
                                    ) : null}
                                  </div>

                                  {renderTechnicalFieldInputs(
                                    rowPrefix,
                                    sub.fields,
                                    (tKey, tVal) =>
                                      handleSubformTechFieldChange(
                                        idx,
                                        sub.uiId,
                                        tKey,
                                        tVal,
                                      ),
                                    'subform',
                                  )}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    <div id="field-subforms" tabIndex={-1}>
                      <Button
                        onClick={handleAddSubform}
                        disabled={!isOpen || subforms.length >= MAX_SUBFORMS_COUNT}
                      >
                        添加配套部件
                      </Button>
                      {fieldErrors.subforms ? (
                        <p role="alert" className="itei-field__error">
                          {fieldErrors.subforms}
                        </p>
                      ) : null}
                    </div>
                  </section>
                ) : null}

                <section className="itei-form-section" aria-label="证明材料压缩包">
                  <div
                    id="field-files"
                    tabIndex={-1}
                    data-guide-target="evidenceZip"
                    data-guide-scope={enterpriseType === 'part' ? 'part' : 'primary'}
                    data-guide-field-id="field-files"
                    className={`itei-field${
                      fieldErrors.files ? ' itei-field--error' : ''
                    }${
                      isFieldGuideActive('evidenceZip', 'field-files')
                        ? ' itei-field--guide-active'
                        : ''
                    }`}
                    onFocus={() => activateGuideField('evidenceZip', 'field-files')}
                    onClick={() => activateGuideField('evidenceZip', 'field-files')}
                  >
                    <span className="itei-field__label">
                      证明材料压缩包
                      <span className="itei-field__label-suffix">（选填）</span>
                    </span>
                    <div data-guide-control="true">
                      <ZipFileUpload
                        slug={resolvedSlug}
                        fieldId={EVIDENCE_ZIP_FIELD_ID}
                        disabled={!isOpen}
                        quotaCanUpload={quotaCanUpload}
                        generationKey={uploadGenerationKey}
                        item={zipItem}
                        onChange={handleZipChange}
                      />
                    </div>
                    {fieldErrors.files ? (
                      <p role="alert" className="itei-field__error">
                        {fieldErrors.files}
                      </p>
                    ) : null}
                  </div>
                </section>

                <div className="itei-step-actions">
                  <Button
                    size="large"
                    onClick={() => {
                      setGlobalError(null);
                      setStep(1);
                    }}
                  >
                    上一步
                  </Button>
                  <Button
                    type="primary"
                    size="large"
                    disabled={!isOpen}
                    onClick={handleProceedToReview}
                  >
                    核对信息
                  </Button>
                </div>
              </>
            )}
          </div>

          {renderGuideAside()}
        </div>
      ) : (
        <div>
          <p style={{ margin: '0 0 16px', color: 'var(--ink-muted)' }}>
            请核对以下填报内容，确认无误后点击底部“确认提交”；提交后生成唯一回执凭证，不支持在线修改。
          </p>

          <section className="itei-review-group" aria-label="填报信息核对">
            <div className="itei-review-group__head">
              <h2 className="itei-review-group__title">填报信息</h2>
              <button
                type="button"
                className="itei-link-btn"
                disabled={isSubmitting}
                onClick={() => handleJumpFromReview(1)}
              >
                修改
              </button>
            </div>
            <table className="itei-review-table">
              <tbody>
                <tr>
                  <th scope="row">填报主体</th>
                  <td>{resolveRespondentTypeLabel(enterpriseType)}</td>
                </tr>
                {enterpriseType === 'hospital' ? (
                  <>
                    <tr>
                      <th scope="row">所在单位</th>
                      <td>{hospitalName.trim().replace(/\s+/g, ' ')}</td>
                    </tr>
                    <tr>
                      <th scope="row">临床科室</th>
                      <td>{department.trim().replace(/\s+/g, ' ')}</td>
                    </tr>
                    <tr>
                      <th scope="row">专家姓名</th>
                      <td>{expertName.trim()}</td>
                    </tr>
                    <tr>
                      <th scope="row">职务职称</th>
                      <td>{title.trim().replace(/\s+/g, ' ')}</td>
                    </tr>
                    <tr>
                      <th scope="row">联系电话</th>
                      <td>{phone.trim()}</td>
                    </tr>
                  </>
                ) : (
                  <>
                    <tr>
                      <th scope="row">企业名称</th>
                      <td>{enterprise.trim().replace(/\s+/g, ' ')}</td>
                    </tr>
                    <tr>
                      <th scope="row">填报人姓名</th>
                      <td>{contactName.trim()}</td>
                    </tr>
                    <tr>
                      <th scope="row">联系电话</th>
                      <td>{phone.trim()}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </section>

          {enterpriseType === 'hospital' ? (
            <section className="itei-review-group" aria-label="装备需求核对">
              <div className="itei-review-group__head">
                <h2 className="itei-review-group__title">
                  临床高端医疗装备需求（共 {demands.length} 项）
                </h2>
                <button
                  type="button"
                  className="itei-link-btn"
                  disabled={isSubmitting}
                  onClick={() =>
                    handleJumpFromReview(2, 'demands.0.equipmentName')
                  }
                >
                  修改
                </button>
              </div>
              {demands.map((item, idx) => (
                <div key={item.uiId}>
                  <div className="itei-review-subhead">
                    {formatHospitalDemandCardTitle(item, idx, scripts['demands.' + idx + '.equipmentName'])}
                  </div>
                  <table className="itei-review-table">
                    <tbody>{renderHospitalDemandReviewRows(item, idx)}</tbody>
                  </table>
                </div>
              ))}
            </section>
          ) : (
            <>
              <section className="itei-review-group" aria-label="产品信息核对">
                <div className="itei-review-group__head">
                  <h2 className="itei-review-group__title">产品信息</h2>
                  <button
                    type="button"
                    className="itei-link-btn"
                    disabled={isSubmitting}
                    onClick={() => handleJumpFromReview(2, 'productName')}
                  >
                    修改
                  </button>
                </div>
                <table className="itei-review-table">
                  <tbody>
                    <tr>
                      <th scope="row">产品名称</th>
                      <td>{scriptText(productName, scripts.productName)}</td>
                    </tr>
                    {enterpriseType === 'whole' ? (
                      <>
                        <tr>
                          <th scope="row">产品类型</th>
                          <td>{productType}</td>
                        </tr>
                        {renderTechnicalReviewRows(wholeFields, 'whole')}
                      </>
                    ) : (
                      <>
                        <tr>
                          <th scope="row">所属环节</th>
                          <td>{partCategory}</td>
                        </tr>
                        <tr>
                          <th scope="row">配套整机</th>
                          <td>{scriptText(supportingMachine, scripts.supportingMachine)}</td>
                        </tr>
                        {renderTechnicalReviewRows(partFields, 'part')}
                      </>
                    )}
                  </tbody>
                </table>
              </section>

              {enterpriseType === 'whole' && subforms.length > 0 ? (
                <section
                  className="itei-review-group"
                  aria-label="配套部件核对"
                >
                  <div className="itei-review-group__head">
                    <h2 className="itei-review-group__title">
                      配套部件（共 {subforms.length} 项）
                    </h2>
                    <button
                      type="button"
                      className="itei-link-btn"
                      disabled={isSubmitting}
                      onClick={() =>
                        handleJumpFromReview(2, 'subforms.0.category')
                      }
                    >
                      修改
                    </button>
                  </div>
                  {subforms.map((sub, idx) => (
                    <div key={sub.uiId}>
                      <div className="itei-review-subhead">
                        配套部件 {idx + 1} · {sub.category}
                      </div>
                      <table className="itei-review-table">
                        <tbody>
                          <tr>
                            <th scope="row">所属环节</th>
                            <td>{sub.category}</td>
                          </tr>
                          {renderTechnicalReviewRows(sub.fields, 'subforms.' + idx)}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </section>
              ) : null}

              {confirmedZipForReview ? (
                <section
                  className="itei-review-group"
                  aria-label="证明材料压缩包核对"
                >
                  <div className="itei-review-group__head">
                    <h2 className="itei-review-group__title">
                      证明材料压缩包
                    </h2>
                    <button
                      type="button"
                      className="itei-link-btn"
                      disabled={isSubmitting}
                      onClick={() => handleJumpFromReview(2, 'files')}
                    >
                      修改
                    </button>
                  </div>
                  <table className="itei-review-table">
                    <tbody>
                      <tr>
                        <th scope="row">文件名称</th>
                        <td>{confirmedZipForReview.originalName}</td>
                      </tr>
                      <tr>
                        <th scope="row">文件大小</th>
                        <td>
                          {formatZipBytes(confirmedZipForReview.sizeBytes)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </section>
              ) : null}
            </>
          )}

          <div className="itei-step-actions">
            <Button
              size="large"
              disabled={isSubmitting}
              onClick={() => {
                setGlobalError(null);
                setStep(2);
              }}
            >
              返回修改
            </Button>
            <Button
              type="primary"
              size="large"
              loading={isSubmitting}
              disabled={isSubmitting || !isOpen}
              onClick={() => void handleConfirmSubmit()}
            >
              确认提交
            </Button>
          </div>
        </div>
      )}

      {/* Respondent Type Switch Data-Loss Prevention Confirmation Modal */}
      <Modal
        open={pendingTypeSwitch !== null}
        title="确认切换填报主体"
        onCancel={() => setPendingTypeSwitch(null)}
        onOk={() => {
          if (pendingTypeSwitch) {
            applyEnterpriseTypeSwitch(pendingTypeSwitch);
          }
        }}
        okText="确认切换"
        cancelText="取消"
        okButtonProps={{ danger: true }}
      >
        <p style={{ margin: 0, lineHeight: 1.65 }}>{switchModalSummary}</p>
      </Modal>

      {/* Non-Empty Subform Deletion Confirmation Modal */}
      <Modal
        open={pendingDeleteSubformId !== null}
        title="确认删除配套部件"
        onCancel={() => setPendingDeleteSubformId(null)}
        onOk={() => {
          if (pendingDeleteSubformId) {
            executeRemoveSubform(pendingDeleteSubformId);
          }
        }}
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
      >
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          删除后将清除该配套部件已填写的所属环节与技术指标内容。
        </p>
      </Modal>

      {/* Non-Empty Hospital Demand Deletion Confirmation Modal */}
      <Modal
        open={pendingDeleteDemandId !== null}
        title="确认删除攻关装备需求"
        onCancel={() => setPendingDeleteDemandId(null)}
        onOk={() => {
          if (pendingDeleteDemandId) {
            executeRemoveDemand(pendingDeleteDemandId);
          }
        }}
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
      >
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          删除后将清除该项攻关装备已填写的临床需求与功能性能要求内容。
        </p>
      </Modal>
    </AppShell>
  );
};

export default FillPage;
