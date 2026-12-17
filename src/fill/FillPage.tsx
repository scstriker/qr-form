import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Input, Radio, Select, Spin } from 'antd';
import type {
  FieldSchema,
  FormTemplate,
  PublicFormStatusResponse,
  SubmitReceiptResponse,
  UploadedFileRef,
} from '../../shared/schema-types';
import { FORM_TEMPLATE } from '../../shared/template';
import { validateSubmissionPayload } from '../../shared/validator';
import { AppShell } from '../components/AppShell';
import { formatBeijingTime } from '../admin/utils/export-core';
import { DualFileUpload, type UploadItemState } from './DualFileUpload';
import { ReceiptView } from './ReceiptView';
import {
  clearDraft,
  createDebouncedDraftSaver,
  loadAvailableDraft,
  loadAvailableSnapshot,
  saveDraftImmediate,
  saveSubmittedSnapshot,
  type DraftRecord,
  type SnapshotRecord,
} from './storage';

export interface FillPageProps {
  slug?: string;
}

interface SectionGroup {
  sectionTitle: string | null;
  fields: FieldSchema[];
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function groupFieldsBySection(fields: FieldSchema[]): SectionGroup[] {
  const groups: SectionGroup[] = [];
  for (const field of fields) {
    const sec = field.section?.trim() || null;
    const last = groups[groups.length - 1];
    if (last && last.sectionTitle === sec) {
      last.fields.push(field);
    } else {
      groups.push({ sectionTitle: sec, fields: [field] });
    }
  }
  return groups;
}

function collectConfirmedRefs(
  template: FormTemplate,
  uploadsMap: Record<string, UploadItemState[]>,
): UploadedFileRef[] {
  const refs: UploadedFileRef[] = [];
  for (const field of template.fields) {
    if (field.type !== 'file') continue;
    for (const item of uploadsMap[field.id] ?? []) {
      if (item.status === 'done' && item.fileId) {
        refs.push({
          fileId: item.fileId,
          fieldId: field.id,
          originalName: item.originalName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
        });
      }
    }
  }
  return refs;
}

function buildUploadsFromRefs(
  template: FormTemplate,
  refs: UploadedFileRef[],
): Record<string, UploadItemState[]> {
  const validFields = new Set(
    template.fields.filter((f) => f.type === 'file').map((f) => f.id),
  );
  const map: Record<string, UploadItemState[]> = {};
  for (const ref of refs) {
    if (!validFields.has(ref.fieldId) || !ref.fileId) continue;
    const list = map[ref.fieldId] ?? [];
    if (!list.some((it) => it.fileId === ref.fileId)) {
      list.push({
        localId: `restored_${ref.fileId}`,
        fieldId: ref.fieldId,
        status: 'done',
        progress: 100,
        originalName: ref.originalName,
        mimeType: ref.mimeType,
        sizeBytes: ref.sizeBytes,
        fileId: ref.fileId,
      });
      map[ref.fieldId] = list;
    }
  }
  return map;
}

export const FillPage: React.FC<FillPageProps> = ({ slug }) => {
  const effectiveSlug = useMemo(
    () => (slug && slug.trim().length > 0 ? slug.trim() : FORM_TEMPLATE.defaultSlug),
    [slug],
  );

  const [formStatus, setFormStatus] = useState<PublicFormStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Contract 4: Form state starts 100% blank on every open / refresh / BFCache pageshow
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [uploadsByField, setUploadsByField] = useState<Record<string, UploadItemState[]>>({});
  const [previousReceipt, setPreviousReceipt] = useState<string | null>(null);

  const [availableDraft, setAvailableDraft] = useState<DraftRecord | null>(null);
  const [availableSnapshot, setAvailableSnapshot] = useState<SnapshotRecord | null>(null);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [receiptResult, setReceiptResult] = useState<SubmitReceiptResponse | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const template = formStatus?.template ?? FORM_TEMPLATE;
  const resolvedSlug = formStatus?.slug ?? effectiveSlug;

  const idempotencyKeyRef = useRef<string>(generateUuid());
  const answersRef = useRef<Record<string, unknown>>(answers);
  answersRef.current = answers;
  const uploadsRef = useRef<Record<string, UploadItemState[]>>(uploadsByField);
  uploadsRef.current = uploadsByField;
  const debouncedSaverRef = useRef(createDebouncedDraftSaver(500));

  const resetToBlank = useCallback(
    (targetSlug: string, targetTemplateId: string) => {
      debouncedSaverRef.current.cancel();
      answersRef.current = {};
      uploadsRef.current = {};
      idempotencyKeyRef.current = generateUuid();
      setAnswers({});
      setUploadsByField({});
      setPreviousReceipt(null);
      setFieldErrors({});
      setSubmitError(null);
      setSubmitting(false);
      setReceiptResult(null);
      setAvailableDraft(loadAvailableDraft(targetSlug, targetTemplateId));
      setAvailableSnapshot(loadAvailableSnapshot(targetSlug, targetTemplateId));
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const res = await fetch(`/api/v1/form/${encodeURIComponent(effectiveSlug)}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          if (!cancelled) {
            setLoadError(body.error || `错误：无法加载表单（HTTP ${res.status}）`);
            setLoading(false);
          }
          return;
        }
        const data = (await res.json()) as PublicFormStatusResponse;
        if (!cancelled) {
          setFormStatus(data);
          resetToBlank(data.slug, data.template.templateId);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setLoadError('错误：网络连接异常，无法读取表单状态');
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      debouncedSaverRef.current.cancel();
    };
  }, [effectiveSlug, resetToBlank]);

  // Contract 4: Handle WeChat / iOS Safari BFCache swipe-back (`pageshow` with `e.persisted`)
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        resetToBlank(resolvedSlug, template.templateId);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [resetToBlank, resolvedSlug, template.templateId]);

  const scheduleDraftPersistence = useCallback(
    (nextAnswers: Record<string, unknown>, nextUploads: Record<string, UploadItemState[]>) => {
      debouncedSaverRef.current.schedule(() => {
        saveDraftImmediate(resolvedSlug, template.templateId, {
          answers: nextAnswers,
          files: collectConfirmedRefs(template, nextUploads),
        });
      });
    },
    [resolvedSlug, template],
  );

  // Any mutation to any field or attachment immediately invalidates the old Idempotency-Key
  const updateFieldValue = useCallback(
    (fieldId: string, value: unknown) => {
      idempotencyKeyRef.current = generateUuid();
      setSubmitError(null);
      setFieldErrors((prev) => {
        if (!prev[fieldId]) return prev;
        const copy = { ...prev };
        delete copy[fieldId];
        return copy;
      });
      setAnswers((prev) => {
        const next = { ...prev, [fieldId]: value };
        answersRef.current = next;
        scheduleDraftPersistence(next, uploadsRef.current);
        return next;
      });
    },
    [scheduleDraftPersistence],
  );

  const handleFieldUploadsChange = useCallback(
    (fieldId: string, updater: (prev: UploadItemState[]) => UploadItemState[]) => {
      idempotencyKeyRef.current = generateUuid();
      setSubmitError(null);
      setFieldErrors((prev) => {
        if (!prev[fieldId]) return prev;
        const copy = { ...prev };
        delete copy[fieldId];
        return copy;
      });
      setUploadsByField((prev) => {
        const currentList = prev[fieldId] ?? [];
        const updatedList = updater(currentList);
        const next = { ...prev, [fieldId]: updatedList };
        uploadsRef.current = next;
        scheduleDraftPersistence(answersRef.current, next);
        return next;
      });
    },
    [scheduleDraftPersistence],
  );

  const handleRestoreDraft = useCallback(() => {
    if (!availableDraft) return;
    idempotencyKeyRef.current = generateUuid();
    const restoredUploads = buildUploadsFromRefs(template, availableDraft.files);
    answersRef.current = { ...availableDraft.answers };
    uploadsRef.current = restoredUploads;
    setAnswers({ ...availableDraft.answers });
    setUploadsByField(restoredUploads);
    setAvailableDraft(null);
    setFieldErrors({});
    setSubmitError(null);
  }, [availableDraft, template]);

  const handleDiscardDraft = useCallback(() => {
    debouncedSaverRef.current.cancel();
    clearDraft(resolvedSlug, template.templateId);
    setAvailableDraft(null);
  }, [resolvedSlug, template.templateId]);

  const handleRestoreSnapshotForResubmit = useCallback(() => {
    if (!availableSnapshot) return;
    idempotencyKeyRef.current = generateUuid();
    const restoredUploads = buildUploadsFromRefs(template, availableSnapshot.files);
    answersRef.current = { ...availableSnapshot.answers };
    uploadsRef.current = restoredUploads;
    setAnswers({ ...availableSnapshot.answers });
    setUploadsByField(restoredUploads);
    setPreviousReceipt(availableSnapshot.receipt);
    setAvailableSnapshot(null);
    setFieldErrors({});
    setSubmitError(null);
  }, [availableSnapshot, template]);

  const hasPendingUpload = useMemo(() => {
    for (const list of Object.values(uploadsByField)) {
      if (list.some((it) => it.status === 'uploading' || it.status === 'confirming')) {
        return true;
      }
    }
    return false;
  }, [uploadsByField]);

  const handleCopyDesktopLink = useCallback(async () => {
    const url = `${window.location.origin}/f/${encodeURIComponent(resolvedSlug)}`;
    const ok = await copyTextSafe(url);
    setCopyFeedback(ok ? '已复制电脑端填写链接' : `链接：${url}`);
  }, [resolvedSlug]);

  const scrollToFirstError = useCallback(
    (errors: Record<string, string>) => {
      for (const field of template.fields) {
        if (errors[field.id]) {
          const el = document.getElementById(`field-wrap-${field.id}`);
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          break;
        }
      }
    },
    [template.fields],
  );

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (submitting || hasPendingUpload || formStatus?.isOpen === false) return;

      const confirmedFiles = collectConfirmedRefs(template, uploadsByField);
      const rawPayload = {
        answers,
        files: confirmedFiles.map((f) => ({ fileId: f.fileId, fieldId: f.fieldId })),
        ...(previousReceipt ? { previousReceipt } : {}),
      };

      const check = validateSubmissionPayload(template, rawPayload);
      if (!check.success) {
        setFieldErrors(check.fieldErrors);
        setSubmitError(check.message);
        scrollToFirstError(check.fieldErrors);
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      setFieldErrors({});

      try {
        const res = await fetch(`/api/v1/form/${encodeURIComponent(resolvedSlug)}/submit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKeyRef.current,
          },
          body: JSON.stringify(check.data),
        });

        const body = (await res.json().catch(() => ({}))) as Partial<SubmitReceiptResponse> & {
          error?: string;
          code?: string;
          fieldErrors?: Record<string, string>;
        };

        if ((res.status === 200 || res.status === 201) && body.receipt && typeof body.seq === 'number') {
          // CRITICAL Contract 4: Cancel queued 500ms draft debounce IMMEDIATELY before clearing draft
          debouncedSaverRef.current.cancel();
          clearDraft(resolvedSlug, template.templateId);

          const receiptObj: SubmitReceiptResponse = {
            receipt: body.receipt,
            seq: body.seq,
            submittedAt: body.submittedAt ?? Math.floor(Date.now() / 1000),
            idempotent: body.idempotent,
          };

          saveSubmittedSnapshot(resolvedSlug, template.templateId, {
            receipt: receiptObj.receipt,
            seq: receiptObj.seq,
            submittedAt: receiptObj.submittedAt * 1000,
            answers: check.data.answers,
            files: confirmedFiles,
          });

          setReceiptResult(receiptObj);
          setSubmitting(false);
          return;
        }

        if (res.status === 409) {
          idempotencyKeyRef.current = generateUuid();
        }
        if (body.fieldErrors) {
          setFieldErrors(body.fieldErrors);
          scrollToFirstError(body.fieldErrors);
        }
        setSubmitError(body.error || `错误：提交未完成（HTTP ${res.status}），可直接点击重试`);
      } catch {
        // Keep identical Idempotency-Key so weak-network retry recovers original receipt if server already committed
        setSubmitError('错误：网络请求超时或中断，未修改内容可直接点击重新提交');
      } finally {
        setSubmitting(false);
      }
    },
    [
      answers,
      formStatus?.isOpen,
      hasPendingUpload,
      previousReceipt,
      resolvedSlug,
      scrollToFirstError,
      submitting,
      template,
      uploadsByField,
    ],
  );

  if (receiptResult) {
    return (
      <ReceiptView
        slug={resolvedSlug}
        templateId={template.templateId}
        title={formStatus?.title || template.title}
        receipt={receiptResult}
        onResetBlank={() => resetToBlank(resolvedSlug, template.templateId)}
      />
    );
  }

  const sectionGroups = groupFieldsBySection(template.fields);
  const isClosed = formStatus !== null && !formStatus.isOpen;

  return (
    <AppShell
      title={formStatus?.title || template.title}
      variant="form"
      showBanner={true}
      headerActions={
        <button type="button" className="itei-header-btn" onClick={() => void handleCopyDesktopLink()}>
          复制电脑端链接
        </button>
      }
    >
      {loading ? (
        <div className="itei-panel" style={{ textAlign: 'center', padding: 40 }}>
          <Spin />
        </div>
      ) : loadError ? (
        <div className="itei-notice-bar itei-notice-bar--error" role="alert">
          <span>{loadError}</span>
        </div>
      ) : (
        <>
          <div className="itei-notice-stack">
            {(template.subtitle || formStatus?.notice || formStatus?.closesAt) && (
              <div className="itei-panel" style={{ marginBottom: 0, padding: '14px 16px' }}>
                {template.subtitle && (
                  <div style={{ fontSize: 14, color: 'var(--ink)' }}>{template.subtitle}</div>
                )}
                {formStatus?.notice && (
                  <div style={{ fontSize: 14, color: 'var(--brand-navy)', marginTop: 6 }}>
                    {formStatus.notice}
                  </div>
                )}
                {formStatus?.closesAt && (
                  <div className="tabular-nums" style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 6 }}>
                    截止时间（北京时间）：{formatBeijingTime(formStatus.closesAt)}
                  </div>
                )}
              </div>
            )}

            {copyFeedback && (
              <div className="itei-notice-bar" role="status">
                <span>{copyFeedback}</span>
              </div>
            )}

            {isClosed && (
              <div className="itei-notice-bar itei-notice-bar--error" role="alert">
                <span>错误：当前表单已暂停或截止收集</span>
              </div>
            )}

            {!isClosed && availableDraft && (
              <div className="itei-notice-bar">
                <span>检测到本机 24 小时内暂存的未提交草稿</span>
                <div className="itei-notice-bar__actions">
                  <Button size="small" type="primary" onClick={handleRestoreDraft}>
                    恢复草稿
                  </Button>
                  <Button size="small" onClick={handleDiscardDraft}>
                    忽略并清除
                  </Button>
                </div>
              </div>
            )}

            {!isClosed && availableSnapshot && !previousReceipt && (
              <div className="itei-notice-bar itei-notice-bar--snapshot">
                <span>
                  检测到本机 72 小时内已提交记录（回执号：{availableSnapshot.receipt}）
                </span>
                <div className="itei-notice-bar__actions">
                  <Button size="small" onClick={handleRestoreSnapshotForResubmit}>
                    调出修改重报
                  </Button>
                </div>
              </div>
            )}

            {previousReceipt && (
              <div className="itei-notice-bar itei-notice-bar--warning">
                <span>当前为更正重报模式，关联前序回执号：{previousReceipt}</span>
              </div>
            )}
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} noValidate>
            <div className="itei-panel">
              {sectionGroups.map((group, gIdx) => (
                <div key={group.sectionTitle ?? `sec_${gIdx}`} className="itei-section">
                  {group.sectionTitle && (
                    <div className="itei-section-header">
                      <h2 className="itei-section-title">{group.sectionTitle}</h2>
                    </div>
                  )}

                  <div style={{ display: 'grid', gap: 20 }}>
                    {group.fields.map((field) => {
                      const val = answers[field.id];
                      const err = fieldErrors[field.id];

                      return (
                        <div key={field.id} id={`field-wrap-${field.id}`}>
                          <label
                            htmlFor={`field-input-${field.id}`}
                            style={{
                              display: 'block',
                              fontWeight: 600,
                              fontSize: 15,
                              marginBottom: 6,
                              color: 'var(--ink)',
                            }}
                          >
                            {field.required && (
                              <span style={{ color: 'var(--brand-red)', marginRight: 4 }}>*</span>
                            )}
                            {field.label}
                            {field.unit ? `（${field.unit}）` : ''}
                          </label>

                          {field.type === 'text' && (
                            <Input
                              id={`field-input-${field.id}`}
                              value={typeof val === 'string' ? val : ''}
                              placeholder={field.placeholder}
                              maxLength={field.maxLength ?? 200}
                              disabled={isClosed}
                              status={err ? 'error' : undefined}
                              onChange={(e) => updateFieldValue(field.id, e.target.value)}
                            />
                          )}

                          {field.type === 'textarea' && (
                            <Input.TextArea
                              id={`field-input-${field.id}`}
                              rows={4}
                              value={typeof val === 'string' ? val : ''}
                              placeholder={field.placeholder}
                              maxLength={field.maxLength ?? 2000}
                              showCount
                              disabled={isClosed}
                              status={err ? 'error' : undefined}
                              onChange={(e) => updateFieldValue(field.id, e.target.value)}
                            />
                          )}

                          {field.type === 'number' && (
                            <Input
                              id={`field-input-${field.id}`}
                              inputMode={field.precision === 0 ? 'numeric' : 'decimal'}
                              value={val === undefined || val === null ? '' : String(val)}
                              placeholder={field.placeholder}
                              suffix={field.unit}
                              disabled={isClosed}
                              status={err ? 'error' : undefined}
                              onChange={(e) => updateFieldValue(field.id, e.target.value)}
                            />
                          )}

                          {field.type === 'date' && (
                            <Input
                              id={`field-input-${field.id}`}
                              type="date"
                              value={typeof val === 'string' ? val : ''}
                              disabled={isClosed}
                              status={err ? 'error' : undefined}
                              onChange={(e) => updateFieldValue(field.id, e.target.value)}
                            />
                          )}

                          {field.type === 'radio' && (
                            <Radio.Group
                              value={typeof val === 'string' ? val : undefined}
                              disabled={isClosed}
                              onChange={(e) => updateFieldValue(field.id, e.target.value)}
                            >
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 20px' }}>
                                {(field.options ?? []).map((opt) => (
                                  <Radio key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </Radio>
                                ))}
                              </div>
                            </Radio.Group>
                          )}

                          {field.type === 'select' && (
                            <Select
                              id={`field-input-${field.id}`}
                              style={{ width: '100%' }}
                              value={typeof val === 'string' && val.length > 0 ? val : undefined}
                              placeholder={field.placeholder || '请选择'}
                              options={field.options ?? []}
                              disabled={isClosed}
                              status={err ? 'error' : undefined}
                              onChange={(nextVal) => updateFieldValue(field.id, nextVal)}
                            />
                          )}

                          {field.type === 'checkbox' && (
                            <Checkbox.Group
                              value={Array.isArray(val) ? (val as string[]) : []}
                              disabled={isClosed}
                              onChange={(checked) => updateFieldValue(field.id, checked)}
                            >
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 20px' }}>
                                {(field.options ?? []).map((opt) => (
                                  <Checkbox key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </Checkbox>
                                ))}
                              </div>
                            </Checkbox.Group>
                          )}

                          {field.type === 'file' && (
                            <DualFileUpload
                              slug={resolvedSlug}
                              field={field}
                              items={uploadsByField[field.id] ?? []}
                              disabled={isClosed}
                              onChange={(updater) => handleFieldUploadsChange(field.id, updater)}
                            />
                          )}

                          {field.helpText && (
                            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 4 }}>
                              {field.helpText}
                            </div>
                          )}

                          {err && (
                            <div className="itei-error-text" role="alert" style={{ marginTop: 4 }}>
                              {err}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {submitError && (
                <div
                  className="itei-notice-bar itei-notice-bar--error"
                  role="alert"
                  style={{ marginTop: 16 }}
                >
                  <span>{submitError}</span>
                </div>
              )}

              <div style={{ marginTop: 24 }}>
                <Button
                  type="primary"
                  htmlType="submit"
                  size="large"
                  block
                  loading={submitting}
                  disabled={isClosed || hasPendingUpload}
                  style={{ height: 46 }}
                >
                  {hasPendingUpload ? '附件上传确认中，请稍候' : '提交填报'}
                </Button>
              </div>
            </div>
          </form>
        </>
      )}
    </AppShell>
  );
};

export default FillPage;
