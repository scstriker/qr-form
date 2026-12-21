import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import type { MedicalSubmissionAnswers } from '../../shared/schema-types';
import { formatBeijingTimestamp } from '../../shared/pdf/beijing-time';

export interface ReceiptDownloadPayload {
  receipt: string;
  seq: number;
  submittedAt: number;
  answers: MedicalSubmissionAnswers;
  attachment?: { originalName: string; sizeBytes: number } | null;
}

export interface ReceiptViewProps {
  receipt: string;
  onReset: () => void;
  seq?: number;
  submittedAt?: number;
  unitLabel?: string;
  respondentTypeLabel?: string;
  downloadPayload?: ReceiptDownloadPayload | null;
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

function triggerBrowserDownload(blob: Blob, filename: string, objectUrls: string[]): void {
  const url = URL.createObjectURL(blob);
  objectUrls.push(url);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export const ReceiptView: React.FC<ReceiptViewProps> = ({
  receipt,
  onReset,
  seq,
  submittedAt,
  unitLabel,
  respondentTypeLabel,
  downloadPayload,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);
  const [downloadState, setDownloadState] = useState<'idle' | 'working' | 'failed'>('idle');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const generationTokenRef = useRef(0);
  const cachedPdfRef = useRef<Blob | null>(null);

  const revokeObjectUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke failures in restricted environments.
      }
    }
    objectUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      generationTokenRef.current += 1;
      cachedPdfRef.current = null;
      revokeObjectUrls();
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, [revokeObjectUrls]);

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

  const handleDownloadMergedPdf = useCallback(async () => {
    if (!downloadPayload) {
      setDownloadState('failed');
      setDownloadError('错误：当前页没有可下载的提交内容，请重新填报后再次提交');
      return;
    }

    const token = generationTokenRef.current + 1;
    generationTokenRef.current = token;
    setDownloadState('working');
    setDownloadError(null);

    try {
      let blob = cachedPdfRef.current;
      if (!blob) {
        const [{ generateFilledSubmissionPdf, filledPdfFilename }, { loadPdfFontBytes }] =
          await Promise.all([
            import('../../shared/pdf/generate'),
            import('./pdf-assets'),
          ]);
        if (generationTokenRef.current !== token) return;
        const fontBytes = await loadPdfFontBytes();
        if (generationTokenRef.current !== token) return;
        const pdfBytes = await generateFilledSubmissionPdf({
          receipt: downloadPayload.receipt,
          seq: downloadPayload.seq,
          submittedAt: downloadPayload.submittedAt,
          answers: downloadPayload.answers,
          attachment: downloadPayload.attachment,
          fontBytes,
        });
        if (generationTokenRef.current !== token) return;
        blob = new Blob([pdfBytes], { type: 'application/pdf' });
        cachedPdfRef.current = blob;
        triggerBrowserDownload(blob, filledPdfFilename(downloadPayload.receipt), objectUrlsRef.current);
      } else {
        const { filledPdfFilename } = await import('../../shared/pdf/generate');
        if (generationTokenRef.current !== token) return;
        triggerBrowserDownload(blob, filledPdfFilename(downloadPayload.receipt), objectUrlsRef.current);
      }
      setDownloadState('idle');
    } catch {
      if (generationTokenRef.current !== token) return;
      cachedPdfRef.current = null;
      setDownloadState('failed');
      setDownloadError('错误：完整表单生成失败，请在本页重试下载，无需重新提交');
    }
  }, [downloadPayload]);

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
        请立即下载回执及完整表单。离开本页、刷新或重新填报后，系统无法再提供本次答卷下载。回执号仅供您自行留存，不能凭回执号在线补下载。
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
        <div className="itei-receipt-download-row">
          <button
            type="button"
            className="itei-upload-btn itei-upload-btn--primary"
            disabled={!downloadPayload || downloadState === 'working'}
            onClick={() => void handleDownloadMergedPdf()}
          >
            {downloadState === 'working' ? '正在生成 PDF…' : '下载回执及完整表单（PDF）'}
          </button>
          <span className="itei-must-download">请填报人务必下载！</span>
        </div>
        {downloadState === 'failed' && downloadError ? (
          <p role="alert" className="itei-field__error" style={{ marginTop: 8 }}>
            {downloadError}
          </p>
        ) : null}

        <div className="itei-form-actions__group">
          <button
            type="button"
            className="itei-upload-btn"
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
          generationTokenRef.current += 1;
          cachedPdfRef.current = null;
          revokeObjectUrls();
          onReset();
        }}
        okText="确认重新填报"
        cancelText="取消"
      >
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          确认清空当前回执并重新填报？离开本页后将无法再次下载本次完整表单，请确认已经下载保存。
        </p>
      </Modal>
    </section>
  );
};

export default ReceiptView;
