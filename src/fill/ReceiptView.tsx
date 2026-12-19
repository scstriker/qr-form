import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';

export interface ReceiptViewProps {
  receipt: string;
  onReset: () => void;
  seq?: number;
  submittedAt?: number;
  unitLabel?: string;
  respondentTypeLabel?: string;
}

const BEIJING_OFFSET_SECONDS = 8 * 3600;

function formatBeijingTimestamp(epochValue?: number): string | null {
  if (epochValue === undefined || !Number.isFinite(epochValue) || epochValue <= 0) {
    return null;
  }
  const seconds =
    epochValue > 1e11 ? Math.floor(epochValue / 1000) : Math.floor(epochValue);
  const shifted = new Date((seconds + BEIJING_OFFSET_SECONDS) * 1000);
  if (Number.isNaN(shifted.getTime())) return null;
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

async function copyReceiptToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to document.execCommand('copy') below.
    }
  }

  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false;
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return Boolean(copied);
  } catch {
    return false;
  }
}

export const ReceiptView: React.FC<ReceiptViewProps> = ({
  receipt,
  onReset,
  seq,
  submittedAt,
  unitLabel,
  respondentTypeLabel,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    const ok = await copyReceiptToClipboard(receipt);
    setCopyState(ok ? 'copied' : 'failed');
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    if (ok) {
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        setCopyState('idle');
      }, 3000);
    }
  }, [receipt]);

  const handlePrint = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }, []);

  const formattedSubmittedAt = formatBeijingTimestamp(submittedAt);
  const hasSummaryRows =
    Boolean(unitLabel?.trim()) ||
    Boolean(respondentTypeLabel && respondentTypeLabel !== '—') ||
    typeof seq === 'number' ||
    Boolean(formattedSubmittedAt);

  return (
    <section
      className="itei-panel itei-receipt-card"
      aria-labelledby="itei-receipt-title"
    >
      <div className="itei-section-header">
        <h2 id="itei-receipt-title" className="itei-receipt-headline">
          提交成功
        </h2>
      </div>

      <p style={{ margin: '12px 0 0', color: 'var(--ink-muted)' }}>
        请妥善留存以下回执号（可复制或打印保存），后续核对填报记录时可凭回执号查询。
      </p>

      <div className="itei-receipt-box">
        <div
          style={{
            fontSize: 'var(--text-sm)',
            lineHeight: 'var(--leading-sm)',
            color: 'var(--ink-muted)',
            fontWeight: 'var(--font-bold)',
            marginBottom: 4,
          }}
        >
          回执号
        </div>
        <div className="itei-receipt-code tabular-nums">{receipt}</div>
      </div>

      {hasSummaryRows ? (
        <table className="itei-review-table" style={{ marginTop: 16 }}>
          <tbody>
            {typeof seq === 'number' ? (
              <tr>
                <th scope="row">提交编号</th>
                <td className="tabular-nums">{seq}</td>
              </tr>
            ) : null}
            {respondentTypeLabel && respondentTypeLabel !== '—' ? (
              <tr>
                <th scope="row">填报主体</th>
                <td>{respondentTypeLabel}</td>
              </tr>
            ) : null}
            {unitLabel?.trim() ? (
              <tr>
                <th scope="row">填报单位</th>
                <td>{unitLabel.trim()}</td>
              </tr>
            ) : null}
            {formattedSubmittedAt ? (
              <tr>
                <th scope="row">提交时间</th>
                <td className="tabular-nums">{formattedSubmittedAt}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      ) : null}

      <div className="itei-form-actions itei-no-print">
        <div className="itei-form-actions__group">
          <button
            type="button"
            className="itei-upload-btn itei-upload-btn--primary"
            onClick={() => void handleCopy()}
          >
            复制回执号
          </button>
          <button
            type="button"
            className="itei-upload-btn"
            onClick={handlePrint}
          >
            打印 / 保存回执
          </button>
          {copyState === 'copied' && (
            <span
              role="status"
              aria-live="polite"
              style={{
                fontSize: 'var(--text-base)',
                color: 'var(--success)',
                fontWeight: 'var(--font-bold)',
              }}
            >
              已复制
            </span>
          )}
          {copyState === 'failed' && (
            <span
              role="alert"
              style={{
                fontSize: 'var(--text-sm)',
                color: 'var(--brand-red)',
                fontWeight: 'var(--font-bold)',
              }}
            >
              浏览器剪贴板受限，请手动选中上方回执号复制
            </span>
          )}
        </div>

        <button
          type="button"
          className="itei-upload-btn"
          onClick={() => setConfirmResetOpen(true)}
        >
          重新填报
        </button>
      </div>

      <Modal
        open={confirmResetOpen}
        title="确认重新填报"
        onCancel={() => setConfirmResetOpen(false)}
        onOk={() => {
          setConfirmResetOpen(false);
          onReset();
        }}
        okText="确认重新填报"
        cancelText="取消"
      >
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          确认清空当前回执并重新填报？返回首页前请确认已保存或记录上方回执号。
        </p>
      </Modal>
    </section>
  );
};

export default ReceiptView;
