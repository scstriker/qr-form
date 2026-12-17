import {
  useCallback,
  useEffect,
  useRef,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import type { FieldSchema } from '../../shared/schema-types';

export interface UploadItemState {
  localId: string;
  fieldId: string;
  status: 'uploading' | 'confirming' | 'done' | 'error';
  progress: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
  fileId?: string;
  errorMessage?: string;
}

export interface DualFileUploadProps {
  slug: string;
  field: FieldSchema;
  items: UploadItemState[];
  disabled?: boolean;
  onChange: (updater: (prev: UploadItemState[]) => UploadItemState[]) => void;
}

const DEFAULT_MAX_COUNT = 1;
const DEFAULT_MAX_SIZE_MB = 20;
const BYTES_PER_DECIMAL_MB = 1_000_000;
const XHR_UPLOAD_TIMEOUT_MS = 180_000;

let localIdCounter = 0;

function createLocalUploadId(fieldId: string): string {
  localIdCounter += 1;
  return `upl_${fieldId}_${Date.now()}_${localIdCounter}`;
}

function ensureErrorPrefix(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) return '错误：附件上传失败，请移除后重试';
  return trimmed.startsWith('错误：') ? trimmed : `错误：${trimmed}`;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function isImageMimeOrName(mimeType: string, fileName: string): boolean {
  if (mimeType.toLowerCase().startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|heic|heif)$/i.test(fileName);
}

function createSafePreviewUrl(file: File): string | undefined {
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(file);
    }
  } catch {
    // Ignore environments without Blob URL support
  }
  return undefined;
}

function revokeSafePreviewUrl(url: string | undefined): void {
  if (!url || !url.startsWith('blob:')) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already revoked URL
  }
}

interface ParsedUploadResponse {
  fileId?: string;
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
  message?: string;
  error?: string;
}

export function DualFileUpload({
  slug,
  field,
  items,
  disabled = false,
  onChange,
}: DualFileUploadProps): ReactElement {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const activeXhrsRef = useRef<Map<string, XMLHttpRequest>>(new Map());
  const ownedPreviewUrlsRef = useRef<Map<string, string>>(new Map());
  const abortedIdsRef = useRef<Set<string>>(new Set());
  const isUnmountedRef = useRef<boolean>(false);

  const acceptCategories =
    field.accept && field.accept.length > 0 ? field.accept : (['image', 'pdf'] as const);
  const allowsImage = acceptCategories.includes('image');
  const allowsPdf = acceptCategories.includes('pdf');

  const maxCount =
    typeof field.maxCount === 'number' && field.maxCount >= 1
      ? Math.floor(field.maxCount)
      : DEFAULT_MAX_COUNT;
  const maxSizeMB =
    typeof field.maxSizeMB === 'number' && field.maxSizeMB > 0
      ? field.maxSizeMB
      : DEFAULT_MAX_SIZE_MB;
  const maxSizeBytes = Math.floor(maxSizeMB * BYTES_PER_DECIMAL_MB);

  const activeNonErrorCount = items.filter((item) => item.status !== 'error').length;
  const buttonsDisabled = disabled || activeNonErrorCount >= maxCount;

  useEffect(() => {
    isUnmountedRef.current = false;
    const xhrsMap = activeXhrsRef.current;
    const urlsMap = ownedPreviewUrlsRef.current;
    const abortedSet = abortedIdsRef.current;

    return () => {
      isUnmountedRef.current = true;
      for (const [localId, xhr] of Array.from(xhrsMap.entries())) {
        abortedSet.add(localId);
        xhrsMap.delete(localId);
        try {
          xhr.abort();
        } catch {
          // Ignore
        }
      }
      for (const [localId, url] of Array.from(urlsMap.entries())) {
        urlsMap.delete(localId);
        revokeSafePreviewUrl(url);
      }
    };
  }, []);

  const updateSingleItem = useCallback(
    (localId: string, patcher: (item: UploadItemState) => UploadItemState) => {
      if (isUnmountedRef.current) return;
      onChange((prev) =>
        prev.map((existing) => (existing.localId === localId ? patcher(existing) : existing)),
      );
    },
    [onChange],
  );

  const startSingleFileUpload = useCallback(
    (file: File) => {
      const localId = createLocalUploadId(field.id);
      const originalName = file.name || 'attachment';
      const mimeType = file.type || 'application/octet-stream';
      const sizeBytes = file.size;

      if (sizeBytes <= 0) {
        onChange((prev) => [
          ...prev,
          {
            localId,
            fieldId: field.id,
            status: 'error',
            progress: 0,
            originalName,
            mimeType,
            sizeBytes: 0,
            errorMessage: '错误：文件为空（0 字节），请重新选择文件',
          },
        ]);
        return;
      }

      if (sizeBytes > maxSizeBytes) {
        onChange((prev) => [
          ...prev,
          {
            localId,
            fieldId: field.id,
            status: 'error',
            progress: 0,
            originalName,
            mimeType,
            sizeBytes,
            errorMessage: `错误：文件超过 ${maxSizeMB} MB，请压缩后重试`,
          },
        ]);
        return;
      }

      const previewUrl = createSafePreviewUrl(file);
      if (previewUrl) {
        ownedPreviewUrlsRef.current.set(localId, previewUrl);
      }

      onChange((prev) => [
        ...(maxCount === 1 ? prev.filter((p) => p.status !== 'error') : prev),
        {
          localId,
          fieldId: field.id,
          status: 'uploading',
          progress: 0,
          originalName,
          mimeType,
          sizeBytes,
          previewUrl,
        },
      ]);

      const xhr = new XMLHttpRequest();
      activeXhrsRef.current.set(localId, xhr);
      xhr.timeout = XHR_UPLOAD_TIMEOUT_MS;

      xhr.open('POST', '/api/v1/files', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Form-Slug', slug);
      xhr.setRequestHeader('X-Field-Id', field.id);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(originalName));

      xhr.upload.onprogress = (event: ProgressEvent<EventTarget>) => {
        if (abortedIdsRef.current.has(localId) || isUnmountedRef.current) return;
        if (!event.lengthComputable || event.total <= 0) return;

        const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
        updateSingleItem(localId, (current) => {
          if (current.status === 'done' || current.status === 'error') return current;
          return {
            ...current,
            progress: percent,
            status: percent >= 100 ? 'confirming' : 'uploading',
          };
        });
      };

      xhr.upload.onload = () => {
        if (abortedIdsRef.current.has(localId) || isUnmountedRef.current) return;
        updateSingleItem(localId, (current) =>
          current.status === 'done' || current.status === 'error'
            ? current
            : { ...current, progress: 100, status: 'confirming' },
        );
      };

      xhr.onload = () => {
        activeXhrsRef.current.delete(localId);
        if (abortedIdsRef.current.has(localId) || isUnmountedRef.current) return;

        let parsed: ParsedUploadResponse | null = null;
        try {
          parsed = JSON.parse(xhr.responseText) as ParsedUploadResponse;
        } catch {
          parsed = null;
        }

        if (
          xhr.status === 201 &&
          parsed &&
          typeof parsed.fileId === 'string' &&
          parsed.fileId.trim() !== ''
        ) {
          updateSingleItem(localId, (current) => ({
            ...current,
            status: 'done',
            progress: 100,
            fileId: parsed!.fileId!.trim(),
            originalName: parsed!.originalName || current.originalName,
            mimeType: parsed!.mimeType || current.mimeType,
            sizeBytes:
              typeof parsed!.sizeBytes === 'number' ? parsed!.sizeBytes : current.sizeBytes,
            errorMessage: undefined,
          }));
          return;
        }

        const serverError = parsed?.error || parsed?.message || `上传失败（HTTP ${xhr.status}）`;
        updateSingleItem(localId, (current) => ({
          ...current,
          status: 'error',
          fileId: undefined,
          errorMessage: ensureErrorPrefix(serverError),
        }));
      };

      xhr.onerror = () => {
        activeXhrsRef.current.delete(localId);
        if (abortedIdsRef.current.has(localId) || isUnmountedRef.current) return;
        updateSingleItem(localId, (current) => ({
          ...current,
          status: 'error',
          fileId: undefined,
          errorMessage: '错误：网络连接中断，请移除后重试',
        }));
      };

      xhr.ontimeout = () => {
        activeXhrsRef.current.delete(localId);
        if (abortedIdsRef.current.has(localId) || isUnmountedRef.current) return;
        updateSingleItem(localId, (current) => ({
          ...current,
          status: 'error',
          fileId: undefined,
          errorMessage: '错误：上传超时，请在网络稳定后重试',
        }));
      };

      xhr.send(file);
    },
    [field.id, maxCount, maxSizeBytes, maxSizeMB, onChange, slug, updateSingleItem],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const selected = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = '';
      if (selected.length === 0) return;

      const remainingSlots = Math.max(0, maxCount - activeNonErrorCount);
      const slice = selected.slice(0, Math.max(1, remainingSlots));
      for (const f of slice) {
        startSingleFileUpload(f);
      }
    },
    [activeNonErrorCount, maxCount, startSingleFileUpload],
  );

  const handleRemove = useCallback(
    (localId: string) => {
      abortedIdsRef.current.add(localId);
      const xhr = activeXhrsRef.current.get(localId);
      if (xhr) {
        activeXhrsRef.current.delete(localId);
        try {
          xhr.abort();
        } catch {
          // Ignore
        }
      }
      const ownedUrl = ownedPreviewUrlsRef.current.get(localId);
      if (ownedUrl) {
        ownedPreviewUrlsRef.current.delete(localId);
        revokeSafePreviewUrl(ownedUrl);
      }
      onChange((prev) => prev.filter((item) => item.localId !== localId));
    },
    [onChange],
  );

  return (
    <div className="itei-upload-card">
      <div className="itei-upload-dual">
        {allowsImage && (
          <>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              multiple={maxCount > 1}
              className="itei-upload-input-hidden"
              disabled={buttonsDisabled}
              onChange={handleFileInputChange}
            />
            <button
              type="button"
              className="itei-upload-btn itei-upload-btn--primary"
              disabled={buttonsDisabled}
              onClick={() => imageInputRef.current?.click()}
            >
              上传图片
            </button>
          </>
        )}

        {allowsPdf && (
          <>
            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple={maxCount > 1}
              className="itei-upload-input-hidden"
              disabled={buttonsDisabled}
              onChange={handleFileInputChange}
            />
            <button
              type="button"
              className={`itei-upload-btn${!allowsImage ? ' itei-upload-btn--primary' : ''}`}
              disabled={buttonsDisabled}
              onClick={() => pdfInputRef.current?.click()}
            >
              上传 PDF / 文件
            </button>
          </>
        )}
      </div>

      {items.length > 0 && (
        <div className="itei-upload-list">
          {items.map((item) => {
            const showImageThumb =
              Boolean(item.previewUrl) && isImageMimeOrName(item.mimeType, item.originalName);

            return (
              <div
                key={item.localId}
                className={`itei-upload-item${item.status === 'error' ? ' itei-upload-item--error' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                  {showImageThumb ? (
                    <img
                      src={item.previewUrl}
                      alt={item.originalName}
                      className="itei-upload-thumb"
                    />
                  ) : (
                    <div className="itei-upload-thumb">
                      {item.originalName.toLowerCase().endsWith('.pdf') ? 'PDF' : 'FILE'}
                    </div>
                  )}

                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 14,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={item.originalName}
                    >
                      {item.originalName}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      {formatFileSize(item.sizeBytes)} ·{' '}
                      {item.status === 'uploading' && `上传中 ${item.progress}%`}
                      {item.status === 'confirming' && '服务器确认中'}
                      {item.status === 'done' && '已就绪'}
                      {item.status === 'error' && (
                        <span className="itei-error-text">{item.errorMessage}</span>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleRemove(item.localId)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--brand-red)',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                    padding: '4px 8px',
                  }}
                >
                  移除
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
