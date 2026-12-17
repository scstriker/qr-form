import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Radio } from 'antd';
import type {
  EnterpriseType,
  MedicalCategory,
  ProductType,
  PublicFormStatusResponse,
  SubmitPayload,
  SubmitReceiptResponse,
  TechnicalFieldKey,
  TechnicalFields,
} from '../../shared/schema-types';
import {
  ENTERPRISE_TYPE_OPTIONS,
  EVIDENCE_ZIP_FIELD_ID,
  FILL_GUIDE_EXAMPLES,
  FORM_TEMPLATE,
  MAX_SUBFORMS_COUNT,
  MAX_SUBMIT_PAYLOAD_BYTES,
  PART_CATEGORIES,
  PRODUCT_TYPE_OPTIONS,
  TECHNICAL_FIELD_DEFS,
  WHOLE_SUBFORM_CATEGORIES,
} from '../../shared/template';
import {
  MAX_CONTACT_NAME_LENGTH,
  MAX_ENTERPRISE_NAME_LENGTH,
  MAX_PRODUCT_NAME_LENGTH,
  MAX_SUPPORTING_MACHINE_LENGTH,
  validateStep1Registration,
  validateSubmissionPayload,
} from '../../shared/validator';
import { AppShell } from '../components/AppShell';
import { ReceiptView } from './ReceiptView';
import {
  ZipFileUpload,
  purgeLegacyFillCaches,
  type ZipUploadItemState,
} from './ZipFileUpload';

export interface FillPageProps {
  slug?: string;
}

type FillStep = 1 | 2 | 3;

interface UiWholeSubform {
  uiId: string;
  collapsed: boolean;
  category: MedicalCategory | '';
  fields: TechnicalFields;
}

const STEP_ITEMS: readonly { step: FillStep; label: string }[] = [
  { step: 1, label: '填报信息' },
  { step: 2, label: '产品信息' },
  { step: 3, label: '核对提交' },
] as const;

const STEP1_ERROR_KEYS: ReadonlySet<string> = new Set([
  'enterpriseType',
  'enterprise',
  'contactName',
  'phone',
]);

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

function hasAnyTechnicalFieldContent(fields: TechnicalFields): boolean {
  return TECHNICAL_FIELD_DEFS.some((def) => fields[def.key].trim().length > 0);
}

function isSubformNonEmpty(sub: UiWholeSubform): boolean {
  return sub.category !== '' || hasAnyTechnicalFieldContent(sub.fields);
}

function formatSubformCardTitle(sub: UiWholeSubform): string {
  const cat = sub.category.trim();
  const tech = sub.fields.techItem.trim();
  if (cat && tech) {
    return `${cat} · ${tech}`;
  }
  if (cat) {
    return cat;
  }
  return '待填写配套部件';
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

function buildOrderedStep2Keys(
  branch: EnterpriseType | '',
  subformCount: number,
): string[] {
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

  const [step, setStep] = useState<FillStep>(1);
  const [uploadGenerationKey, setUploadGenerationKey] = useState<number>(0);

  // Step 1 in-memory fields
  const [enterpriseType, setEnterpriseType] = useState<EnterpriseType | ''>('');
  const [enterprise, setEnterprise] = useState<string>('');
  const [contactName, setContactName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');

  // Step 2 shared & branch-specific in-memory fields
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

  // Feedback, dialogs, and receipt state
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [receipt, setReceipt] = useState<string | null>(null);

  const [guideModalOpen, setGuideModalOpen] = useState<boolean>(false);
  const [pendingTypeSwitch, setPendingTypeSwitch] =
    useState<EnterpriseType | null>(null);
  const [pendingDeleteSubformId, setPendingDeleteSubformId] = useState<
    string | null
  >(null);

  const subformUidSeqRef = useRef<number>(0);
  const idempotencyKeyRef = useRef<string>('');
  if (!idempotencyKeyRef.current) {
    idempotencyKeyRef.current = generateUuidV4();
  }
  const lockedRetryRequestRef = useRef<{
    key: string;
    serializedBody: string;
  } | null>(null);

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

  const resetAllFormInputs = useCallback(() => {
    setEnterpriseType('');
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
    setFieldErrors({});
    setGlobalError(null);
    setIsSubmitting(false);
    setGuideModalOpen(false);
    setPendingTypeSwitch(null);
    setPendingDeleteSubformId(null);
    setUploadGenerationKey((prev) => prev + 1);
    rotateIdempotencyKey();
  }, [rotateIdempotencyKey]);

  const resetAllToBlank = useCallback(() => {
    purgeLegacyFillCaches();
    resetAllFormInputs();
    setStep(1);
    setReceipt(null);
  }, [resetAllFormInputs]);

  const fetchPublicStatus = useCallback(async (targetSlug: string) => {
    try {
      const res = await fetch(
        `/api/v1/form/${encodeURIComponent(targetSlug)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        },
      );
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
        setStatusError(msg);
        return;
      }
      const data = (await res.json()) as PublicFormStatusResponse;
      setFormStatus(data);
      setStatusError(null);
    } catch {
      setStatusError('错误：无法连接服务器读取表单状态，请检查网络后刷新重试');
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

  const isOpen = statusError ? false : (formStatus?.isOpen ?? true);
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

  const applyEnterpriseTypeSwitch = useCallback(
    (nextType: EnterpriseType) => {
      if (nextType === 'part') {
        setProductType('');
        setWholeFields(createEmptyTechnicalFields());
        setSubforms([]);
      } else {
        setPartCategory('');
        setSupportingMachine('');
        setPartFields(createEmptyTechnicalFields());
      }

      setEnterpriseType(nextType);
      setPendingTypeSwitch(null);
      setFieldErrors((prev) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (STEP1_ERROR_KEYS.has(k) && k !== 'enterpriseType') {
            next[k] = v;
          }
        }
        return next;
      });
      setGlobalError(null);
      rotateIdempotencyKey();
    },
    [rotateIdempotencyKey],
  );

  const handleEnterpriseTypeSelect = useCallback(
    (nextType: EnterpriseType) => {
      if (nextType === enterpriseType) return;

      if (enterpriseType === 'whole' && nextType === 'part' && hasWholeExclusiveContent) {
        setPendingTypeSwitch('part');
        return;
      }
      if (enterpriseType === 'part' && nextType === 'whole' && hasPartExclusiveContent) {
        setPendingTypeSwitch('whole');
        return;
      }

      applyEnterpriseTypeSwitch(nextType);
    },
    [
      applyEnterpriseTypeSwitch,
      enterpriseType,
      hasPartExclusiveContent,
      hasWholeExclusiveContent,
    ],
  );

  const handlePhoneInput = useCallback(
    (rawValue: string) => {
      const digitsOnly = rawValue.replace(/\D+/g, '').slice(0, 11);
      setPhone(digitsOnly);
      clearSingleFieldError('phone');
      rotateIdempotencyKey();
    },
    [clearSingleFieldError, rotateIdempotencyKey],
  );

  const handleStep1Next = useCallback(() => {
    const check = validateStep1Registration({
      enterpriseType: enterpriseType || undefined,
      enterprise,
      contactName,
      phone,
    });

    if (!check.success) {
      setFieldErrors((prev) => ({
        ...prev,
        ...check.fieldErrors,
      }));
      const firstKey = resolveFirstErrorKey(check.fieldErrors, [
        'enterpriseType',
        'enterprise',
        'contactName',
        'phone',
      ]);
      if (firstKey) {
        scrollAndFocusField(firstKey);
      }
      return;
    }

    setEnterprise(check.data.enterprise);
    setContactName(check.data.contactName);
    setPhone(check.data.phone);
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
  }, [contactName, enterprise, enterpriseType, phone]);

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
      setSubforms((prev) => prev.filter((item) => item.uiId !== uiId));
      setFieldErrors((prev) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!k.startsWith('subforms.')) {
            next[k] = v;
          }
        }
        return next;
      });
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
    const files =
      zipItem && zipItem.status === 'done' && zipItem.fileId
        ? [{ fileId: zipItem.fileId, fieldId: EVIDENCE_ZIP_FIELD_ID }]
        : [];

    if (enterpriseType === 'whole') {
      return {
        answers: {
          enterpriseType: 'whole',
          enterprise,
          contactName,
          phone,
          productName,
          productType,
          whole: { ...wholeFields },
          // Strictly strip internal React uiId & collapsed flags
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
    enterprise,
    enterpriseType,
    partCategory,
    partFields,
    phone,
    productName,
    productType,
    subforms,
    supportingMachine,
    wholeFields,
    zipItem,
  ]);

  const applyValidationFailuresAndFocus = useCallback(
    (errorsMap: Record<string, string>) => {
      setFieldErrors(errorsMap);

      const errorSubformIndices = new Set<number>();
      for (const key of Object.keys(errorsMap)) {
        const match = /^subforms\.(\d+)(?:\.|$)/.exec(key);
        if (match && match[1] !== undefined) {
          errorSubformIndices.add(Number(match[1]));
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

      const step1First = resolveFirstErrorKey(errorsMap, [
        'enterpriseType',
        'enterprise',
        'contactName',
        'phone',
      ]);
      if (step1First && Object.prototype.hasOwnProperty.call(errorsMap, step1First) && STEP1_ERROR_KEYS.has(step1First)) {
        setStep(1);
        scrollAndFocusField(step1First);
        return;
      }

      setStep(2);
      const step2Ordered = buildOrderedStep2Keys(enterpriseType, subforms.length);
      const firstKey = resolveFirstErrorKey(errorsMap, step2Ordered);
      if (firstKey) {
        scrollAndFocusField(firstKey);
      }
    },
    [enterpriseType, subforms.length],
  );

  const handleProceedToReview = useCallback(() => {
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
        '错误：填报文字总体积超过单次提交上限（256 KB），请精简指标描述并将详尽材料放入证明材料压缩包',
      );
      return;
    }

    setFieldErrors({});
    setGlobalError(null);
    setStep(3);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [applyValidationFailuresAndFocus, buildCandidatePayload, zipItem]);

  const handleConfirmSubmit = useCallback(async () => {
    if (isSubmitting || !isOpen) return;

    const currentKey = idempotencyKeyRef.current;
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
        },
      );

      if (res.status === 200 || res.status === 201) {
        const data = (await res.json()) as SubmitReceiptResponse;
        resetAllFormInputs();
        setReceipt(data.receipt);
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
      setGlobalError(
        '错误：网络连接中断或服务器未响应，当前填写内容与附件已完整保留，可直接点击确认提交重试',
      );
    } finally {
      setIsSubmitting(false);
    }
  }, [
    applyValidationFailuresAndFocus,
    buildCandidatePayload,
    isOpen,
    isSubmitting,
    resetAllFormInputs,
    resolvedSlug,
    rotateIdempotencyKey,
  ]);

  const handleStepBarClick = useCallback(
    (targetStep: FillStep) => {
      if (isSubmitting || targetStep >= step) return;
      setGlobalError(null);
      setStep(targetStep);
    },
    [isSubmitting, step],
  );

  const handleReceiptReset = useCallback(() => {
    resetAllToBlank();
    void fetchPublicStatus(effectiveSlug);
  }, [effectiveSlug, fetchPublicStatus, resetAllToBlank]);

  const renderTechnicalFieldInputs = (
    prefix: string,
    values: TechnicalFields,
    onFieldChange: (key: TechnicalFieldKey, val: string) => void,
  ) =>
    TECHNICAL_FIELD_DEFS.map((def) => {
      const errKey = `${prefix}.${def.key}`;
      const domId = errorKeyToDomId(errKey);
      const errMsg = fieldErrors[errKey];
      const isSingleLine = def.key === 'techItem';

      return (
        <div
          key={errKey}
          className={`itei-field${errMsg ? ' itei-field--error' : ''}`}
        >
          <label htmlFor={domId} className="itei-field__label">
            {def.required ? (
              <span className="itei-field__req" aria-hidden="true">
                *
              </span>
            ) : null}
            {def.label}
          </label>
          {def.requirementNote ? (
            <p className="itei-field__note">{def.requirementNote}</p>
          ) : null}
          {isSingleLine ? (
            <input
              id={domId}
              type="text"
              value={values[def.key]}
              maxLength={def.maxLength}
              disabled={!isOpen}
              onChange={(e) => onFieldChange(def.key, e.target.value)}
            />
          ) : (
            <textarea
              id={domId}
              rows={4}
              value={values[def.key]}
              maxLength={def.maxLength}
              disabled={!isOpen}
              onChange={(e) => onFieldChange(def.key, e.target.value)}
            />
          )}
          {errMsg ? (
            <p role="alert" className="itei-field__error">
              {errMsg}
            </p>
          ) : null}
        </div>
      );
    });

  const renderTechnicalReviewRows = (values: TechnicalFields) =>
    TECHNICAL_FIELD_DEFS.map((def) => {
      const val = values[def.key].trim();
      if (!def.required && val.length === 0) {
        return null;
      }
      return (
        <tr key={def.key}>
          <th scope="row">{def.label}</th>
          <td>{val}</td>
        </tr>
      );
    });

  const stepBarNode =
    receipt === null ? (
      <nav className="itei-step-bar" aria-label="填报流程步骤">
        {STEP_ITEMS.map((item) => {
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
    receipt === null &&
    (Boolean(statusError) ||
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
      {formStatus !== null && !formStatus.isOpen ? (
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

  const activeGuideSpec =
    enterpriseType === 'part'
      ? FILL_GUIDE_EXAMPLES.part
      : FILL_GUIDE_EXAMPLES.whole;

  const confirmedZipForReview =
    zipItem && zipItem.status === 'done' && zipItem.fileId ? zipItem : null;

  return (
    <AppShell
      title="高端医疗装备产品征集"
      variant="form"
      subHeader={stepBarNode}
      notice={noticeStackNode}
    >
      {receipt !== null ? (
        <ReceiptView receipt={receipt} onReset={handleReceiptReset} />
      ) : step === 1 ? (
        <div>
          <section className="itei-form-section" aria-label="填报信息">
            <div
              className={`itei-field${
                fieldErrors.enterpriseType ? ' itei-field--error' : ''
              }`}
            >
              <span className="itei-field__label">
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
                企业类型
              </span>
              <div id="field-enterpriseType" tabIndex={-1}>
                <Radio.Group
                  value={enterpriseType || undefined}
                  disabled={!isOpen}
                  onChange={(e) =>
                    handleEnterpriseTypeSelect(e.target.value as EnterpriseType)
                  }
                >
                  {ENTERPRISE_TYPE_OPTIONS.map((opt) => (
                    <Radio key={opt.value} value={opt.value}>
                      {opt.label}
                    </Radio>
                  ))}
                </Radio.Group>
              </div>
              {fieldErrors.enterpriseType ? (
                <p role="alert" className="itei-field__error">
                  {fieldErrors.enterpriseType}
                </p>
              ) : null}
            </div>

            <div
              className={`itei-field${
                fieldErrors.enterprise ? ' itei-field--error' : ''
              }`}
            >
              <label htmlFor="field-enterprise" className="itei-field__label">
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
                企业名称
              </label>
              <input
                id="field-enterprise"
                type="text"
                value={enterprise}
                maxLength={MAX_ENTERPRISE_NAME_LENGTH}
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
              <label htmlFor="field-contactName" className="itei-field__label">
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
                填报人姓名
              </label>
              <input
                id="field-contactName"
                type="text"
                value={contactName}
                maxLength={MAX_CONTACT_NAME_LENGTH}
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
                手机号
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
          </section>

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
        </div>
      ) : step === 2 ? (
        <div>
          <section className="itei-form-section" aria-label="产品信息">
            <div className="itei-form-section__header">
              <h2 className="itei-form-section__title">
                {enterpriseType === 'part' ? '零部件产品信息' : '整机产品信息'}
              </h2>
              <Button size="small" onClick={() => setGuideModalOpen(true)}>
                填写说明
              </Button>
            </div>

            <div
              className={`itei-field${
                fieldErrors.productName ? ' itei-field--error' : ''
              }`}
            >
              <label htmlFor="field-productName" className="itei-field__label">
                <span className="itei-field__req" aria-hidden="true">
                  *
                </span>
                产品名称
              </label>
              <input
                id="field-productName"
                type="text"
                value={productName}
                maxLength={MAX_PRODUCT_NAME_LENGTH}
                placeholder="请输入征集产品名称"
                disabled={!isOpen}
                onChange={(e) => {
                  setProductName(e.target.value);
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
                  className={`itei-field${
                    fieldErrors.productType ? ' itei-field--error' : ''
                  }`}
                >
                  <span className="itei-field__label">
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    产品类型
                  </span>
                  <div id="field-productType" tabIndex={-1}>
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
                )}
              </>
            ) : (
              <>
                <div
                  className={`itei-field${
                    fieldErrors.category ? ' itei-field--error' : ''
                  }`}
                >
                  <label htmlFor="field-category" className="itei-field__label">
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    所属环节
                  </label>
                  <select
                    id="field-category"
                    value={partCategory}
                    disabled={!isOpen}
                    onChange={(e) => {
                      setPartCategory(e.target.value as MedicalCategory | '');
                      clearSingleFieldError('category');
                      rotateIdempotencyKey();
                    }}
                  >
                    <option value="">请选择所属环节</option>
                    {PART_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.category ? (
                    <p role="alert" className="itei-field__error">
                      {fieldErrors.category}
                    </p>
                  ) : null}
                </div>

                <div
                  className={`itei-field${
                    fieldErrors.supportingMachine ? ' itei-field--error' : ''
                  }`}
                >
                  <label
                    htmlFor="field-supportingMachine"
                    className="itei-field__label"
                  >
                    <span className="itei-field__req" aria-hidden="true">
                      *
                    </span>
                    配套整机
                  </label>
                  <p className="itei-field__note">
                    可填写配套整机名称、型号或整机企业
                  </p>
                  <textarea
                    id="field-supportingMachine"
                    rows={2}
                    value={supportingMachine}
                    maxLength={MAX_SUPPORTING_MACHINE_LENGTH}
                    disabled={!isOpen}
                    onChange={(e) => {
                      setSupportingMachine(e.target.value);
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
                            {formatSubformCardTitle(sub)}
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
                              className={`itei-field${
                                catErr ? ' itei-field--error' : ''
                              }`}
                            >
                              <label
                                htmlFor={catDomId}
                                className="itei-field__label"
                              >
                                <span
                                  className="itei-field__req"
                                  aria-hidden="true"
                                >
                                  *
                                </span>
                                所属环节
                              </label>
                              <select
                                id={catDomId}
                                value={sub.category}
                                disabled={!isOpen}
                                onChange={(e) =>
                                  handleSubformCategoryChange(
                                    idx,
                                    sub.uiId,
                                    e.target.value as MedicalCategory | '',
                                  )
                                }
                              >
                                <option value="">请选择所属环节</option>
                                {WHOLE_SUBFORM_CATEGORIES.map((cat) => (
                                  <option key={cat} value={cat}>
                                    {cat}
                                  </option>
                                ))}
                              </select>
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
              className={`itei-field${
                fieldErrors.files ? ' itei-field--error' : ''
              }`}
            >
              <span className="itei-field__label">证明材料压缩包</span>
              <ZipFileUpload
                slug={resolvedSlug}
                fieldId={EVIDENCE_ZIP_FIELD_ID}
                disabled={!isOpen}
                quotaCanUpload={quotaCanUpload}
                generationKey={uploadGenerationKey}
                item={zipItem}
                onChange={handleZipChange}
              />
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
        </div>
      ) : (
        <div>
          <section className="itei-review-group" aria-label="填报信息核对">
            <div className="itei-review-group__head">
              <h2 className="itei-review-group__title">填报信息</h2>
            </div>
            <table className="itei-review-table">
              <tbody>
                <tr>
                  <th scope="row">企业类型</th>
                  <td>
                    {enterpriseType === 'part' ? '零部件企业' : '整机企业'}
                  </td>
                </tr>
                <tr>
                  <th scope="row">企业名称</th>
                  <td>{enterprise.trim().replace(/\s+/g, ' ')}</td>
                </tr>
                <tr>
                  <th scope="row">填报人姓名</th>
                  <td>{contactName.trim()}</td>
                </tr>
                <tr>
                  <th scope="row">手机号</th>
                  <td>{phone.trim()}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="itei-review-group" aria-label="产品信息核对">
            <div className="itei-review-group__head">
              <h2 className="itei-review-group__title">产品信息</h2>
            </div>
            <table className="itei-review-table">
              <tbody>
                <tr>
                  <th scope="row">产品名称</th>
                  <td>{productName.trim()}</td>
                </tr>
                {enterpriseType === 'whole' ? (
                  <>
                    <tr>
                      <th scope="row">产品类型</th>
                      <td>{productType}</td>
                    </tr>
                    {renderTechnicalReviewRows(wholeFields)}
                  </>
                ) : (
                  <>
                    <tr>
                      <th scope="row">所属环节</th>
                      <td>{partCategory}</td>
                    </tr>
                    <tr>
                      <th scope="row">配套整机</th>
                      <td>{supportingMachine.trim()}</td>
                    </tr>
                    {renderTechnicalReviewRows(partFields)}
                  </>
                )}
              </tbody>
            </table>
          </section>

          {enterpriseType === 'whole' && subforms.length > 0 ? (
            <section className="itei-review-group" aria-label="配套部件核对">
              <div className="itei-review-group__head">
                <h2 className="itei-review-group__title">配套部件</h2>
              </div>
              {subforms.map((sub, idx) => (
                <div
                  key={sub.uiId}
                  style={
                    idx > 0
                      ? { borderTop: '2px solid var(--border)' }
                      : undefined
                  }
                >
                  <table className="itei-review-table">
                    <tbody>
                      <tr>
                        <th scope="row">所属环节</th>
                        <td>{sub.category}</td>
                      </tr>
                      {renderTechnicalReviewRows(sub.fields)}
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
                <h2 className="itei-review-group__title">证明材料压缩包</h2>
              </div>
              <table className="itei-review-table">
                <tbody>
                  <tr>
                    <th scope="row">文件名称</th>
                    <td>{confirmedZipForReview.originalName}</td>
                  </tr>
                  <tr>
                    <th scope="row">文件大小</th>
                    <td>{formatZipBytes(confirmedZipForReview.sizeBytes)}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          ) : null}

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

      {/* Enterprise Type Switch Data-Loss Prevention Confirmation Modal */}
      <Modal
        open={pendingTypeSwitch !== null}
        title="确认切换企业类型"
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
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          {pendingTypeSwitch === 'part'
            ? '切换为零部件企业将清除已填写的产品类型、整机技术指标及配套部件内容；企业信息、产品名称与已上传的证明材料压缩包将保留。'
            : '切换为整机企业将清除已填写的所属环节、配套整机及零部件技术指标内容；企业信息、产品名称与已上传的证明材料压缩包将保留。'}
        </p>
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

      {/* On-Demand Format Reference Modal (Read-Only, Zero Auto-Fill Button) */}
      <Modal
        open={guideModalOpen}
        title={activeGuideSpec.heading}
        onCancel={() => setGuideModalOpen(false)}
        footer={
          <Button onClick={() => setGuideModalOpen(false)}>关闭</Button>
        }
        width={720}
      >
        <div className="itei-notice-bar" style={{ marginBottom: 16 }}>
          <span>
            {activeGuideSpec.disclaimer} {activeGuideSpec.scopeNote}
          </span>
        </div>

        <div className="itei-review-group" style={{ marginBottom: 16 }}>
          <div className="itei-review-group__head">
            <h3 className="itei-review-group__title">
              {activeGuideSpec.primaryExample.title}
            </h3>
          </div>
          <table className="itei-review-table">
            <tbody>
              <tr>
                <th scope="row">产品名称</th>
                <td>{activeGuideSpec.productNameExample}</td>
              </tr>
              {activeGuideSpec.productTypeExample ? (
                <tr>
                  <th scope="row">产品类型</th>
                  <td>{activeGuideSpec.productTypeExample}</td>
                </tr>
              ) : null}
              <tr>
                <th scope="row">所属环节</th>
                <td>{activeGuideSpec.primaryExample.categoryLabel}</td>
              </tr>
              {activeGuideSpec.supportingMachineExample ? (
                <tr>
                  <th scope="row">配套整机</th>
                  <td>{activeGuideSpec.supportingMachineExample}</td>
                </tr>
              ) : null}
              {TECHNICAL_FIELD_DEFS.map((def) => {
                const sampleVal =
                  activeGuideSpec.primaryExample.fields[def.key];
                if (!sampleVal) return null;
                return (
                  <tr key={def.key}>
                    <th scope="row">{def.label}</th>
                    <td>{sampleVal}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {activeGuideSpec.subformExamples?.map((subEx) => (
          <div
            key={subEx.title}
            className="itei-review-group"
            style={{ marginBottom: 16 }}
          >
            <div className="itei-review-group__head">
              <h3 className="itei-review-group__title">
                {subEx.title}（{subEx.categoryLabel}）
              </h3>
            </div>
            <table className="itei-review-table">
              <tbody>
                {TECHNICAL_FIELD_DEFS.map((def) => {
                  const sampleVal = subEx.fields[def.key];
                  if (!sampleVal) return null;
                  return (
                    <tr key={def.key}>
                      <th scope="row">{def.label}</th>
                      <td>{sampleVal}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
      </Modal>
    </AppShell>
  );
};

export default FillPage;
