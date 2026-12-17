import React, { useCallback, useEffect, useRef } from 'react';
import type { UploadedFileRef } from '../../shared/schema-types';
import { EVIDENCE_ZIP_FIELD_ID, MAX_ZIP_UPLOAD_BYTES } from '../../shared/template';
import {
  ZIP_MAX_SINGLE_FILE_BYTES,
  hasValidZipExtension,
  validateZipBlob,
} from '../../shared/zip-structure';

export interface ZipUploadItemState {
  localId: string;
  originalName: string;
  sizeBytes: number;
  progress: number;
  status: 'validating' | 'uploading' | 'verifying' | 'done' | 'error';
  fileId?: string;
  errorMessage?: string;
}

export interface ZipFileUploadProps {
  slug: string;
  fieldId?: string;
  disabled?: boolean;
  quotaCanUpload?: boolean;
  generationKey?: number;
  item: ZipUploadItemState | null;
  onChange: (next: ZipUploadItemState | null) => void;
}

const XHR_UPLOAD_TIMEOUT_MS = 300_000;

const LEGACY_FILL_CACHE_PREFIXES: readonly string[] = [
  'iteiform:draft:',
  'iteiform:snap:',
  'iteiform_draft_',
  'iteiform_snapshot_',
  'medequip.survey.',
];

const LEGACY_INDEXED_DB_NAME = 'medequip-survey-files';

let localZipUploadSeq = 0;

function createLocalZipUploadId(fieldId: string): string {
  localZipUploadSeq += 1;
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `zip_${fieldId}_${Date.now()}_${localZipUploadSeq}_${rand}`;
}

function isLegacyFillStorageKey(key: string): boolean {
  if (key.startsWith('iteiform:admin:')) {
    return false;
  }
  for (const prefix of LEGACY_FILL_CACHE_PREFIXES) {
    if (key.startsWith(prefix)) {
      return true;
    }
  }
  if (
    key.startsWith('iteiform:v21:') &&
    (key.endsWith(':draft') || key.endsWith(':snapshot'))
  ) {
    return true;
  }
  return false;
}

function purgeStorageBucket(getStorage: () => Storage | null | undefined): void {
  let storage: Storage | null | undefined;
  try {
    storage = getStorage();
  } catch {
    return;
  }
  if (!storage) return;

  try {
    const matchingKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (typeof key === 'string' && isLegacyFillStorageKey(key)) {
        matchingKeys.push(key);
      }
    }
    for (const key of matchingKeys) {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore restricted WebView key deletion errors.
      }
    }
  } catch {
    // Ignore restricted WebView storage enumeration errors.
  }
}

/**
 * Targeted cleanup of legacy fill draft/snapshot browser caches across `localStorage`,
 * `sessionStorage`, and legacy prototype `IndexedDB`, strictly preserving `iteiform:admin:*`
 * and unrelated site storage keys.
 */
export function purgeLegacyFillCaches(): void {
  if (typeof globalThis !== 'undefined') {
    purgeStorageBucket(() => ('localStorage' in globalThis ? globalThis.localStorage : null));
    purgeStorageBucket(() => ('sessionStorage' in globalThis ? globalThis.sessionStorage : null));
  }

  try {
    if (
      typeof indexedDB !== 'undefined' &&
      indexedDB !== null &&
      typeof indexedDB.deleteDatabase === 'function'
    ) {
      indexedDB.deleteDatabase(LEGACY_INDEXED_DB_NAME);
    }
  } catch {
    // Ignore restricted WebView IndexedDB errors.
  }
}

/**
 * Converts a confirmed (`status === 'done'` with `fileId`) `ZipUploadItemState`
 * into an `UploadedFileRef`, or `null` if no confirmed attachment exists.
 */
export function toUploadedZipFileRef(
  item: ZipUploadItemState | null,
  fieldId: string = EVIDENCE_ZIP_FIELD_ID,
): UploadedFileRef | null {
  if (!item || item.status !== 'done' || !item.fileId) {
    return null;
  }
  return {
    fileId: item.fileId,
    fieldId,
    originalName: item.originalName,
    mimeType: 'application/zip',
    sizeBytes: item.sizeBytes,
  };
}

function ensureErrorPrefix(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return '错误：压缩包上传未完成，请移除后重新选择文件';
  }
  return trimmed.startsWith('错误：') ? trimmed : `错误：${trimmed}`;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

interface ParsedUploadJson {
  fileId?: string;
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
  code?: string;
  error?: string;
  message?: string;
}

function parseJsonSafe(rawText: string): ParsedUploadJson | null {
  if (!rawText) return null;
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as ParsedUploadJson;
    }
  } catch {
    // Ignore non-JSON gateway responses.
  }
  return null;
}

function resolveHttpErrorMessage(status: number, body: ParsedUploadJson | null): string {
  const serverText =
    (typeof body?.error === 'string' && body.error.trim()) ||
    (typeof body?.message === 'string' && body.message.trim()) ||
    '';

  if (serverText) {
    return ensureErrorPrefix(serverText);
  }

  switch (status) {
    case 410:
      return '错误：当前征集已停止收集或已超过截止时间，无法上传附件';
    case 411:
      return '错误：缺少有效的文件长度头（Content-Length），请更换浏览器后重试';
    case 413:
      return '错误：单个 ZIP 压缩包超过 50 MB 上限，请精简后重新上传';
    case 415:
      return '错误：服务端压缩包结构校验未通过，请确认上传的是标准非空 .zip 文件';
    case 429:
      return '错误：上传请求过于频繁，请稍候重试';
    case 507:
      return '错误：当前项目附件总存储空间已满，您可以点击“移除”放弃附件并继续提交文字答卷';
    default:
      return `错误：服务端处理压缩包未完成（HTTP ${status || 0}），请重试或移除附件后提交文字答卷`;
  }
}

export const ZipFileUpload: React.FC<ZipFileUploadProps> = ({
  slug,
  fieldId = EVIDENCE_ZIP_FIELD_ID,
  disabled = false,
  quotaCanUpload = true,
  generationKey = 0,
  item,
  onChange,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeXhrRef = useRef<XMLHttpRequest | null>(null);
  const operationTokenRef = useRef<number>(0);
  const isUnmountedRef = useRef<boolean>(false);

  const latestGenerationRef = useRef<number>(generationKey);
  latestGenerationRef.current = generationKey;
  const previousGenerationRef = useRef<number>(generationKey);

  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;

  const abortActiveOperation = useCallback(() => {
    operationTokenRef.current += 1;
    const xhr = activeXhrRef.current;
    activeXhrRef.current = null;
    if (xhr) {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors on already-closed XHR instances.
      }
    }
  }, []);

  // Immediately abort any in-flight XHR and invalidate late callbacks when generationKey changes
  useEffect(() => {
    if (previousGenerationRef.current !== generationKey) {
      previousGenerationRef.current = generationKey;
      abortActiveOperation();
    }
  }, [abortActiveOperation, generationKey]);

  // Abort in-flight XHR and isolate pending async callbacks on unmount
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      abortActiveOperation();
    };
  }, [abortActiveOperation]);

  const processSelectedFiles = useCallback(
    async (files: readonly File[]) => {
      if (disabled || files.length === 0) return;

      // Cancel any prior upload or pre-flight validation before starting the new action
      abortActiveOperation();
      const opToken = operationTokenRef.current;
      const opGeneration = latestGenerationRef.current;

      const isCurrentOperation = (): boolean =>
        !isUnmountedRef.current &&
        operationTokenRef.current === opToken &&
        latestGenerationRef.current === opGeneration;

      const emitChange = (next: ZipUploadItemState | null): void => {
        if (!isCurrentOperation()) return;
        latestOnChangeRef.current(next);
      };

      const maxBytes = Math.min(MAX_ZIP_UPLOAD_BYTES, ZIP_MAX_SINGLE_FILE_BYTES);

      // Strictly reject multi-file drops or multi-file selections with zero network requests
      if (files.length > 1) {
        const first = files[0];
        emitChange({
          localId: createLocalZipUploadId(fieldId),
          originalName: first?.name || '多选文件',
          sizeBytes: first?.size ?? 0,
          progress: 0,
          status: 'error',
          errorMessage: '错误：整份答卷最多只能上传 1 个 ZIP 文件',
        });
        return;
      }

      const file = files[0]!;
      const localId = createLocalZipUploadId(fieldId);
      const originalName = file.name || 'archive.zip';
      const sizeBytes = file.size;

      if (!quotaCanUpload) {
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：当前项目附件存储空间已满，请点击“移除”后直接提交文字答卷',
        });
        return;
      }

      // Pre-flight 1: Strict .zip extension check
      if (!hasValidZipExtension(originalName)) {
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：仅支持上传扩展名为 .zip 的压缩包文件',
        });
        return;
      }

      // Pre-flight 2: Exact 1..50,000,000 byte size check
      if (sizeBytes <= 0) {
        emitChange({
          localId,
          originalName,
          sizeBytes: 0,
          progress: 0,
          status: 'error',
          errorMessage: '错误：所选压缩包文件为空（0 字节），请重新打包后上传',
        });
        return;
      }

      if (sizeBytes > maxBytes) {
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：单个 ZIP 压缩包不能超过 50 MB，请精简或压缩后重新上传',
        });
        return;
      }

      // Pre-flight 3: Bounded-memory real outer ZIP container verification via Blob.slice()
      emitChange({
        localId,
        originalName,
        sizeBytes,
        progress: 0,
        status: 'validating',
      });

      let zipCheck: Awaited<ReturnType<typeof validateZipBlob>>;
      try {
        zipCheck = await validateZipBlob(file, originalName, maxBytes);
      } catch {
        if (!isCurrentOperation()) return;
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：无法读取所选压缩包文件，请确认文件未被占用后重新选择',
        });
        return;
      }

      if (!isCurrentOperation()) {
        return;
      }

      if (!zipCheck.valid) {
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: ensureErrorPrefix(
            zipCheck.error || '错误：压缩包结构校验未通过，请重新打包为标准非空 .zip 文件',
          ),
        });
        return;
      }

      // Pre-flight passed: stream raw binary File via XHR with strict HTTP 201 gate
      const xhr = new XMLHttpRequest();
      activeXhrRef.current = xhr;
      xhr.timeout = XHR_UPLOAD_TIMEOUT_MS;

      let settled = false;

      xhr.open('POST', '/api/v1/files', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Form-Slug', slug);
      xhr.setRequestHeader('X-Field-Id', fieldId);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(originalName));

      emitChange({
        localId,
        originalName,
        sizeBytes,
        progress: 0,
        status: 'uploading',
      });

      xhr.upload.onprogress = (event: ProgressEvent<EventTarget>) => {
        if (settled || !isCurrentOperation()) return;
        if (!event.lengthComputable || event.total <= 0) return;

        if (event.loaded < event.total) {
          const pct = Math.min(99, Math.max(0, Math.floor((event.loaded / event.total) * 100)));
          emitChange({
            localId,
            originalName,
            sizeBytes,
            progress: pct,
            status: 'uploading',
          });
        } else {
          // 100% bytes sent, awaiting server R2 + D1 verification and HTTP 201 fileId
          emitChange({
            localId,
            originalName,
            sizeBytes,
            progress: 100,
            status: 'verifying',
          });
        }
      };

      xhr.upload.onload = () => {
        if (settled || !isCurrentOperation()) return;
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 100,
          status: 'verifying',
        });
      };

      xhr.onload = () => {
        if (settled || !isCurrentOperation()) return;
        settled = true;
        if (activeXhrRef.current === xhr) {
          activeXhrRef.current = null;
        }

        const body = parseJsonSafe(xhr.responseText);

        // Strict HTTP 201 Gate: ONLY status 201 with non-empty fileId sets status 'done'
        if (
          xhr.status === 201 &&
          body !== null &&
          typeof body.fileId === 'string' &&
          body.fileId.trim() !== ''
        ) {
          emitChange({
            localId,
            originalName:
              typeof body.originalName === 'string' && body.originalName.trim() !== ''
                ? body.originalName
                : originalName,
            sizeBytes:
              typeof body.sizeBytes === 'number' && Number.isFinite(body.sizeBytes)
                ? body.sizeBytes
                : sizeBytes,
            progress: 100,
            status: 'done',
            fileId: body.fileId.trim(),
          });
          return;
        }

        const errorMessage =
          xhr.status === 201
            ? '错误：服务端未返回有效附件凭证，请点击“更换”重新上传或“移除”后继续填报'
            : resolveHttpErrorMessage(xhr.status, body);

        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage,
        });
      };

      xhr.onerror = () => {
        if (settled || !isCurrentOperation()) return;
        settled = true;
        if (activeXhrRef.current === xhr) {
          activeXhrRef.current = null;
        }
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：网络连接中断，压缩包上传未完成，请重试或点击“移除”继续提交文字答卷',
        });
      };

      xhr.ontimeout = () => {
        if (settled || !isCurrentOperation()) return;
        settled = true;
        if (activeXhrRef.current === xhr) {
          activeXhrRef.current = null;
        }
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：压缩包上传超时，请在网络稳定后重试或点击“移除”继续提交文字答卷',
        });
      };

      xhr.onabort = () => {
        if (activeXhrRef.current === xhr) {
          activeXhrRef.current = null;
        }
      };

      try {
        xhr.send(file);
      } catch {
        settled = true;
        if (activeXhrRef.current === xhr) {
          activeXhrRef.current = null;
        }
        emitChange({
          localId,
          originalName,
          sizeBytes,
          progress: 0,
          status: 'error',
          errorMessage: '错误：浏览器无法读取所选压缩包文件流，请重新选择文件上传',
        });
      }
    },
    [abortActiveOperation, disabled, fieldId, quotaCanUpload, slug],
  );

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const selected = event.target.files ? Array.from(event.target.files) : [];
      try {
        event.target.value = '';
      } catch {
        // Ignore read-only test DOM input value resets.
      }
      if (selected.length > 0) {
        void processSelectedFiles(selected);
      }
    },
    [processSelectedFiles],
  );

  const handleDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (disabled) return;
      event.preventDefault();
    },
    [disabled],
  );

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (disabled) return;
      event.preventDefault();
      const dropped = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
      if (dropped.length > 0) {
        void processSelectedFiles(dropped);
      }
    },
    [disabled, processSelectedFiles],
  );

  const handleOpenPicker = useCallback(() => {
    if (disabled || (!quotaCanUpload && item === null)) return;
    fileInputRef.current?.click();
  }, [disabled, item, quotaCanUpload]);

  const handleRemove = useCallback(() => {
    if (disabled) return;
    abortActiveOperation();
    latestOnChangeRef.current(null);
  }, [abortActiveOperation, disabled]);

  const isError = item?.status === 'error';
  const uploadTriggerDisabled = disabled || !quotaCanUpload;

  let statusLabel = '';
  if (item) {
    switch (item.status) {
      case 'validating':
        statusLabel = '校验压缩包结构中…';
        break;
      case 'uploading':
        statusLabel = `上传中 ${item.progress}%`;
        break;
      case 'verifying':
        statusLabel = '服务端校验中…';
        break;
      case 'done':
        statusLabel = '已上传';
        break;
      case 'error':
        statusLabel = '上传未通过';
        break;
    }
  }

  return (
    <div
      className={isError ? 'itei-zip-upload itei-zip-upload--error' : 'itei-zip-upload'}
      data-field-id={fieldId}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        disabled={uploadTriggerDisabled}
        className="itei-upload-input-hidden"
        aria-label="上传 ZIP（选填，限 1 个，最大 50 MB）"
        onChange={handleInputChange}
      />

      {item === null ? (
        <>
          <div className="itei-zip-upload__controls">
            <button
              type="button"
              className="itei-upload-btn"
              disabled={uploadTriggerDisabled}
              onClick={handleOpenPicker}
            >
              上传 ZIP（选填，限 1 个，最大 50 MB）
            </button>
          </div>
          {!quotaCanUpload && (
            <div className="itei-zip-upload__hint" role="status">
              当前项目附件存储空间已满，暂不接收附件上传，您可直接继续填报并提交文字答卷。
            </div>
          )}
        </>
      ) : (
        <div
          className={
            isError
              ? 'itei-zip-upload__file itei-zip-upload__file--error'
              : 'itei-zip-upload__file'
          }
        >
          <div className="itei-zip-upload__file-info">
            <div className="itei-zip-upload__file-name" title={item.originalName}>
              {item.originalName}
            </div>
            <div className="itei-zip-upload__file-meta" aria-live="polite">
              <span>{formatByteSize(item.sizeBytes)}</span>
              {' · '}
              <span>{statusLabel}</span>
            </div>

            {(item.status === 'uploading' || item.status === 'verifying') && (
              <div
                className="itei-zip-upload__progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={item.progress}
                aria-label={`${item.originalName} 上传进度`}
              >
                <div
                  className="itei-zip-upload__progress-bar"
                  style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }}
                />
              </div>
            )}

            {isError && (
              <p className="itei-field__error" role="alert">
                {ensureErrorPrefix(item.errorMessage || '错误：压缩包上传未通过')}
              </p>
            )}
          </div>

          <div className="itei-zip-upload__controls">
            <button
              type="button"
              className="itei-upload-btn"
              disabled={uploadTriggerDisabled}
              onClick={handleOpenPicker}
            >
              更换
            </button>
            <button
              type="button"
              className="itei-upload-btn"
              disabled={disabled}
              onClick={handleRemove}
            >
              移除
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ZipFileUpload;
