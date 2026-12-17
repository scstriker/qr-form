import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface ReceiptViewProps {
  receipt: string;
  onReset: () => void;
  seq?: number;
  submittedAt?: number;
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

  if (typeof document === 'undefined') {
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
    return copied;
  } catch {
    return false;
  }
}

export const ReceiptView: React.FC<ReceiptViewProps> = ({ receipt, onReset }) => {
  const [copied, setCopied] = useState<boolean>(false);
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
    if (ok) {
      setCopied(true);
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        setCopied(false);
      }, 2500);
    }
  }, [receipt]);

  return (
    <section
      className="itei-panel"
      aria-labelledby="itei-receipt-title"
      style={{ maxWidth: 680, margin: '16px auto' }}
    >
      <div className="itei-section-header">
        <h2 id="itei-receipt-title" className="itei-section-title">
          提交成功
        </h2>
      </div>

      <div
        style={{
          marginTop: 16,
          padding: '14px 16px',
          border: '1px solid var(--border)',
          backgroundColor: 'var(--surface-sunken)',
        }}
      >
        <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 4 }}>回执号</div>
        <div
          className="code tabular-nums"
          style={{
            fontSize: 18,
            lineHeight: '26px',
            fontWeight: 700,
            color: 'var(--ink)',
            userSelect: 'all',
            wordBreak: 'break-all',
          }}
        >
          {receipt}
        </div>
      </div>

      <div className="itei-form-actions">
        <div className="itei-form-actions__group">
          <button
            type="button"
            className="itei-upload-btn"
            onClick={() => void handleCopy()}
          >
            复制回执号
          </button>
          {copied && (
            <span
              role="status"
              aria-live="polite"
              style={{ fontSize: 14, color: 'var(--ink-muted)' }}
            >
              已复制
            </span>
          )}
        </div>

        <button
          type="button"
          className="itei-upload-btn itei-upload-btn--primary"
          onClick={onReset}
        >
          重新填报
        </button>
      </div>
    </section>
  );
};

export default ReceiptView;
