import { adminApiBase } from './api';
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Switch } from 'antd';
import type { AdminCollectionConfig } from '../../shared/schema-types';
import { isValidIsoCalendarDate } from '../../shared/validator';

export interface PublishModalProps {
  open: boolean;
  config: AdminCollectionConfig | null;
  onClose: () => void;
  onSaved: (updated: AdminCollectionConfig) => void;
}

type QrTargetMode = 'unified' | 'hospital' | 'whole' | 'part';

const QR_TARGET_OPTIONS: readonly {
  value: QrTargetMode;
  label: string;
  fileSuffix: string;
}[] = [
  { value: 'unified', label: '统一首页', fileSuffix: '统一首页' },
  { value: 'hospital', label: '医院侧直达', fileSuffix: '医院侧需求调研' },
  { value: 'whole', label: '整机企业直达', fileSuffix: '整机侧产品征集' },
  { value: 'part', label: '零部件企业直达', fileSuffix: '部件侧产品征集' },
] as const;

const BEIJING_OFFSET_SECONDS = 8 * 3600;
const STRICT_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function ensureErrorPrefix(msg: string): string {
  const trimmed = msg.trim();
  if (!trimmed) return '错误：操作失败，请稍后重试';
  return trimmed.startsWith('错误：') ? trimmed : `错误：${trimmed}`;
}

export function epochSecondsToBeijingDateAndTime(
  epochValue: number | null | undefined,
): { date: string; time: string } {
  if (
    epochValue === null ||
    epochValue === undefined ||
    !Number.isFinite(epochValue)
  ) {
    return { date: '', time: '' };
  }
  const seconds =
    epochValue > 1e11 ? Math.floor(epochValue / 1000) : Math.floor(epochValue);
  const shifted = new Date((seconds + BEIJING_OFFSET_SECONDS) * 1000);
  if (Number.isNaN(shifted.getTime())) {
    return { date: '', time: '' };
  }
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return {
    date: `${yyyy}-${mm}-${dd}`,
    time: `${hh}:${min}`,
  };
}

export function beijingDateAndTimeToEpochSeconds(
  rawDate: string,
  rawTime: string,
): number | null {
  const dateTrimmed = rawDate.trim();
  const timeTrimmed = rawTime.trim();

  if (!dateTrimmed && !timeTrimmed) {
    return null;
  }
  if (!dateTrimmed && timeTrimmed) {
    return Number.NaN;
  }
  if (!isValidIsoCalendarDate(dateTrimmed)) {
    return Number.NaN;
  }

  const resolvedTime = timeTrimmed || '23:59';
  const timeMatch = STRICT_TIME_REGEX.exec(resolvedTime);
  if (!timeMatch) {
    return Number.NaN;
  }

  const [yStr, mStr, dStr] = dateTrimmed.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  if (Number.isNaN(utcMs)) {
    return Number.NaN;
  }
  return Math.floor(utcMs / 1000) - BEIJING_OFFSET_SECONDS;
}

function unwrapConfigPayload(payload: unknown): AdminCollectionConfig | null {
  if (!payload || typeof payload !== 'object') return null;
  if (
    'config' in payload &&
    (payload as { config?: unknown }).config &&
    typeof (payload as { config?: unknown }).config === 'object'
  ) {
    const inner = (payload as { config: Partial<AdminCollectionConfig> }).config;
    return typeof inner.slug === 'string' ? (inner as AdminCollectionConfig) : null;
  }
  const direct = payload as Partial<AdminCollectionConfig>;
  return typeof direct.slug === 'string' ? (direct as AdminCollectionConfig) : null;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = Boolean(document.execCommand('copy'));
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
}

export function PublishModal({
  open,
  config,
  onClose,
  onSaved,
}: PublishModalProps): React.ReactElement {
  const [isOpenState, setIsOpenState] = useState<boolean>(true);
  const [closesDateInput, setClosesDateInput] = useState<string>('');
  const [closesTimeInput, setClosesTimeInput] = useState<string>('');
  const [noticeInput, setNoticeInput] = useState<string>('');
  const [qrMode, setQrMode] = useState<QrTargetMode>('unified');

  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState<boolean>(false);

  const shareUrl = useMemo(() => {
    if (!config?.slug) return '';
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://form.sensor-cloud.org';
    const base = `${origin}/f/${encodeURIComponent(config.slug)}`;
    if (qrMode === 'unified') {
      return base;
    }
    return `${base}?side=${encodeURIComponent(qrMode)}`;
  }, [config?.slug, qrMode]);

  useEffect(() => {
    if (!open || !config) return;
    setIsOpenState(Boolean(config.isOpen));
    const parsedDt = epochSecondsToBeijingDateAndTime(config.closesAt);
    setClosesDateInput(parsedDt.date);
    setClosesTimeInput(parsedDt.time);
    setNoticeInput(config.notice ?? '');
    setQrMode('unified');
    setErrorMsg(null);
    setFeedbackMsg(null);
  }, [open, config]);

  useEffect(() => {
    if (!open || !shareUrl) {
      setQrDataUrl(null);
      return;
    }

    let cancelled = false;
    setQrLoading(true);

    void (async () => {
      try {
        const QRCode = await import('qrcode');
        const toDataURL =
          typeof QRCode.toDataURL === 'function'
            ? QRCode.toDataURL
            : QRCode.default?.toDataURL;

        if (typeof toDataURL !== 'function') {
          throw new Error('二维码模块加载失败');
        }

        const pngUrl = await toDataURL(shareUrl, {
          width: 520,
          margin: 2,
          color: {
            dark: '#044470',
            light: '#ffffff',
          },
        });

        if (!cancelled) {
          setQrDataUrl(pngUrl);
          setQrLoading(false);
        }
      } catch {
        if (!cancelled) {
          setErrorMsg('错误：二维码本地生成失败');
          setQrDataUrl(null);
          setQrLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, shareUrl]);

  const handleDownloadQr = () => {
    if (!qrDataUrl || !config?.slug) return;
    const suffix =
      QR_TARGET_OPTIONS.find((item) => item.value === qrMode)?.fileSuffix ??
      '填报';
    const anchor = document.createElement('a');
    anchor.href = qrDataUrl;
    anchor.download = `${config.slug}_${suffix}_二维码.png`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setFeedbackMsg('二维码 PNG 已下载');
  };

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) {
      setFeedbackMsg('填报链接已复制');
      setErrorMsg(null);
    } else {
      setErrorMsg('错误：剪贴板受限，请手动复制下方链接');
    }
  };

  const handleClearDeadline = () => {
    setClosesDateInput('');
    setClosesTimeInput('');
  };

  const handleSave = async () => {
    if (!config) return;
    setErrorMsg(null);
    setFeedbackMsg(null);

    const parsedClosesAt = beijingDateAndTimeToEpochSeconds(
      closesDateInput,
      closesTimeInput,
    );
    if (parsedClosesAt !== null && Number.isNaN(parsedClosesAt)) {
      setErrorMsg('错误：自动截止日期或时间格式无效，请完整选择有效日期与时间');
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`${adminApiBase()}/config`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isOpen: isOpenState,
          closesAt: parsedClosesAt,
          notice: noticeInput,
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      } & Record<string, unknown>;
      const updated = unwrapConfigPayload(body);

      if (!response.ok || !updated) {
        setErrorMsg(
          ensureErrorPrefix(
            typeof body.error === 'string' && body.error
              ? body.error
              : `保存失败（HTTP ${response.status}）`,
          ),
        );
        return;
      }

      onSaved(updated);
      onClose();
    } catch {
      setErrorMsg('错误：网络请求异常，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="收集设置与投放二维码"
      onCancel={onClose}
      width={760}
      footer={
        <Space size={12}>
          <Button onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button
            type="primary"
            onClick={() => void handleSave()}
            loading={saving}
            disabled={!config}
          >
            保存设置
          </Button>
        </Space>
      }
    >
      {errorMsg && (
        <Alert type="error" showIcon={false} message={errorMsg} style={{ marginBottom: 16 }} />
      )}
      {feedbackMsg && !errorMsg && (
        <Alert
          type="success"
          showIcon={false}
          message={feedbackMsg}
          style={{ marginBottom: 16 }}
        />
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 24,
          alignItems: 'start',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div>
            <div
              style={{
                fontWeight: 'var(--font-bold)',
                fontSize: 'var(--text-base)',
                marginBottom: 8,
              }}
            >
              收集开关状态
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Switch
                checked={isOpenState}
                onChange={setIsOpenState}
                aria-label="收集状态"
              />
              <span
                className={
                  isOpenState
                    ? 'itei-tag itei-tag--lg itei-tag--active'
                    : 'itei-tag itei-tag--lg itei-tag--danger'
                }
              >
                {isOpenState ? '收集中' : '已暂停'}
              </span>
            </div>
          </div>

          <div>
            <div
              style={{
                fontWeight: 'var(--font-bold)',
                fontSize: 'var(--text-base)',
                marginBottom: 8,
              }}
            >
              自动截止时间（北京时间，选填）
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                id="itei-closes-date"
                type="date"
                aria-label="截止日期（北京时间）"
                value={closesDateInput}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setClosesDateInput(nextDate);
                  if (nextDate && !closesTimeInput) {
                    setClosesTimeInput('23:59');
                  }
                }}
                style={{
                  flex: '1 1 144px',
                  minHeight: 'var(--control-height)',
                  padding: '0 10px',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 2,
                  fontFamily: 'var(--font-sans)',
                  fontSize: 'var(--text-base)',
                }}
              />
              <input
                id="itei-closes-time"
                type="time"
                aria-label="截止时间（北京时间）"
                value={closesTimeInput}
                onChange={(e) => setClosesTimeInput(e.target.value)}
                style={{
                  flex: '0 1 116px',
                  minHeight: 'var(--control-height)',
                  padding: '0 10px',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 2,
                  fontFamily: 'var(--font-sans)',
                  fontSize: 'var(--text-base)',
                }}
              />
              <Button
                onClick={handleClearDeadline}
                disabled={!closesDateInput && !closesTimeInput}
              >
                清空
              </Button>
            </div>
          </div>

          <div>
            <label
              htmlFor="itei-notice"
              style={{
                display: 'block',
                fontWeight: 'var(--font-bold)',
                fontSize: 'var(--text-base)',
                marginBottom: 8,
              }}
            >
              填报页顶部公告（选填）
            </label>
            <Input.TextArea
              id="itei-notice"
              value={noticeInput}
              onChange={(e) => setNoticeInput(e.target.value)}
              rows={4}
              maxLength={1000}
              showCount
              placeholder="选填，填写后将展示于公开填报页顶部"
            />
          </div>
        </div>

        <div
          style={{
            background: 'var(--surface-sunken)',
            border: '1px solid var(--border-strong)',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div style={{ width: '100%' }}>
            <div
              style={{
                fontWeight: 'var(--font-bold)',
                fontSize: 'var(--text-base)',
                marginBottom: 8,
              }}
            >
              选择投放渠道二维码
            </div>
            <div
              role="radiogroup"
              aria-label="二维码投放渠道"
              className="itei-qr-channel-grid"
            >
              {QR_TARGET_OPTIONS.map((opt) => {
                const selected = qrMode === opt.value;
                return (
                  <label
                    key={opt.value}
                    className={`itei-radio-option${selected ? ' is-selected' : ''}`}
                  >
                    <input
                      type="radio"
                      name="qrTargetMode"
                      value={opt.value}
                      checked={selected}
                      onChange={() => setQrMode(opt.value)}
                    />
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div
            style={{
              width: 220,
              height: 220,
              background: '#ffffff',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 10,
            }}
          >
            {qrLoading ? (
              <span style={{ fontSize: 'var(--text-base)', color: 'var(--ink-muted)' }}>
                二维码生成中…
              </span>
            ) : qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="填报二维码"
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
            ) : null}
          </div>

          <Input
            value={shareUrl}
            readOnly
            aria-label="填报链接"
            className="code"
            onFocus={(e) => e.currentTarget.select()}
          />

          <div
            style={{
              width: '100%',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
            }}
          >
            <Button
              type="primary"
              onClick={handleDownloadQr}
              disabled={!qrDataUrl || qrLoading}
            >
              下载二维码 PNG
            </Button>
            <Button onClick={() => void handleCopyLink()} disabled={!shareUrl}>
              复制填报链接
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export default PublishModal;
