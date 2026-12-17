import React, { useCallback, useState } from 'react';
import { Button } from 'antd';
import type { SubmitReceiptResponse } from '../../shared/schema-types';
import { AppShell } from '../components/AppShell';
import { formatBeijingTime } from '../admin/utils/export-core';
import { clearAllLocalFormCache } from './storage';

export interface ReceiptViewProps {
  slug: string;
  templateId: string;
  title: string;
  receipt: SubmitReceiptResponse;
  onResetBlank: () => void;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to textarea copy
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

export const ReceiptView: React.FC<ReceiptViewProps> = ({
  slug,
  templateId,
  title,
  receipt,
  onResetBlank,
}) => {
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const [cacheCleared, setCacheCleared] = useState<boolean>(false);

  const handleCopyReceipt = useCallback(async () => {
    const ok = await copyTextWithFallback(receipt.receipt);
    setFeedbackText(ok ? '已复制回执号' : '请长按回执号手动复制');
  }, [receipt.receipt]);

  const handleClearCache = useCallback(() => {
    clearAllLocalFormCache(slug, templateId);
    setCacheCleared(true);
    setFeedbackText('本机填报缓存已清空');
  }, [slug, templateId]);

  return (
    <AppShell title={title} variant="form" showBanner={true}>
      <section className="itei-panel" style={{ maxWidth: 680, margin: '16px auto' }}>
        <div className="itei-section-header">
          <h2 className="itei-section-title">已收到填报信息</h2>
        </div>

        <div style={{ display: 'grid', gap: 12 }}>
          <div
            style={{
              background: 'var(--surface-sunken)',
              border: '1px solid var(--border)',
              padding: '12px 16px',
            }}
          >
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 4 }}>回执号</div>
            <div
              className="code tabular-nums"
              style={{ fontSize: 18, fontWeight: 700, userSelect: 'all' }}
            >
              {receipt.receipt}
            </div>
          </div>

          <div
            style={{
              background: 'var(--surface-sunken)',
              border: '1px solid var(--border)',
              padding: '12px 16px',
            }}
          >
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginBottom: 4 }}>
              提交时间（北京时间）
            </div>
            <div className="tabular-nums" style={{ fontSize: 15 }}>
              {formatBeijingTime(receipt.submittedAt)}
            </div>
          </div>
        </div>

        {feedbackText && (
          <div
            role="status"
            className="itei-notice-bar"
            style={{ marginTop: 16, marginBottom: 0 }}
          >
            <span>{feedbackText}</span>
          </div>
        )}

        <div style={{ marginTop: 20, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <Button type="primary" onClick={() => void handleCopyReceipt()}>
            复制回执号
          </Button>
          <Button onClick={handleClearCache} disabled={cacheCleared}>
            清空本机缓存
          </Button>
          <Button onClick={onResetBlank}>返回空白填报页</Button>
        </div>
      </section>
    </AppShell>
  );
};
