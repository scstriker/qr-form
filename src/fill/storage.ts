import type { UploadedFileRef } from '../../shared/schema-types';

export const DRAFT_TTL_MS = 24 * 3600 * 1000;
export const SNAPSHOT_TTL_MS = 72 * 3600 * 1000;

const STORAGE_KEY_PREFIX = 'iteiform:v21';

export interface DraftRecord {
  savedAt: number;
  answers: Record<string, unknown>;
  files: UploadedFileRef[];
}

export interface SnapshotRecord {
  submittedAt: number;
  receipt: string;
  seq: number;
  answers: Record<string, unknown>;
  files: UploadedFileRef[];
}

export interface DebouncedDraftSaver {
  schedule(task: () => void): void;
  cancel(): void;
  isPending(): boolean;
}

function buildDraftKey(slug: string, templateId: string): string {
  return `${STORAGE_KEY_PREFIX}:${slug}:${templateId}:draft`;
}

function buildSnapshotKey(slug: string, templateId: string): string {
  return `${STORAGE_KEY_PREFIX}:${slug}:${templateId}:snapshot`;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeGetItem(key: string): string | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): boolean {
  const storage = getSafeLocalStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemoveItem(key: string): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore restricted WebView storage errors
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isUploadedFileRefLike(value: unknown): value is UploadedFileRef {
  return (
    isPlainRecord(value) &&
    typeof value.fileId === 'string' &&
    value.fileId.trim() !== '' &&
    typeof value.fieldId === 'string' &&
    value.fieldId.trim() !== ''
  );
}

function isAnswerValueBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'number') return Number.isNaN(value);
  if (typeof value === 'boolean') return value === false;
  if (Array.isArray(value)) {
    return value.length === 0 || value.every((entry) => isAnswerValueBlank(entry));
  }
  if (isPlainRecord(value)) {
    const entries = Object.values(value);
    return entries.length === 0 || entries.every((entry) => isAnswerValueBlank(entry));
  }
  return false;
}

function isDraftPayloadBlank(
  answers: Record<string, unknown>,
  files: readonly UploadedFileRef[],
): boolean {
  if (files.length > 0) return false;
  const values = Object.values(answers);
  return values.length === 0 || values.every((value) => isAnswerValueBlank(value));
}

export function loadAvailableDraft(
  slug: string,
  templateId: string,
  nowMs?: number,
): DraftRecord | null {
  const key = buildDraftKey(slug, templateId);
  const raw = safeGetItem(key);
  if (!raw) return null;

  const now = nowMs ?? Date.now();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      safeRemoveItem(key);
      return null;
    }
    const { savedAt, answers, files } = parsed;
    if (
      typeof savedAt !== 'number' ||
      !Number.isFinite(savedAt) ||
      savedAt <= 0 ||
      !isPlainRecord(answers) ||
      !Array.isArray(files) ||
      !files.every(isUploadedFileRefLike)
    ) {
      safeRemoveItem(key);
      return null;
    }
    if (now - savedAt > DRAFT_TTL_MS || isDraftPayloadBlank(answers, files)) {
      safeRemoveItem(key);
      return null;
    }
    return {
      savedAt,
      answers: { ...answers },
      files: files.map((file) => ({ ...file })),
    };
  } catch {
    safeRemoveItem(key);
    return null;
  }
}

export function saveDraftImmediate(
  slug: string,
  templateId: string,
  payload: { answers: Record<string, unknown>; files: UploadedFileRef[] },
  nowMs?: number,
): void {
  const answers = isPlainRecord(payload.answers) ? payload.answers : {};
  const files = Array.isArray(payload.files) ? payload.files : [];
  if (isDraftPayloadBlank(answers, files)) {
    return;
  }
  const record: DraftRecord = {
    savedAt: nowMs ?? Date.now(),
    answers,
    files,
  };
  safeSetItem(buildDraftKey(slug, templateId), JSON.stringify(record));
}

export function clearDraft(slug: string, templateId: string): void {
  safeRemoveItem(buildDraftKey(slug, templateId));
}

/**
 * Cancellable 500ms debounced draft saver.
 * Calling `.cancel()` on submit prevents queued timers from resurrecting ghost drafts.
 */
export function createDebouncedDraftSaver(delayMs = 500): DebouncedDraftSaver {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  const normalizedDelay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 500;

  const cancel = (): void => {
    generation += 1;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const schedule = (task: () => void): void => {
    generation += 1;
    const scheduledGeneration = generation;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    timerId = setTimeout(() => {
      timerId = null;
      if (scheduledGeneration !== generation) return;
      task();
    }, normalizedDelay);
  };

  return {
    schedule,
    cancel,
    isPending: () => timerId !== null,
  };
}

export function loadAvailableSnapshot(
  slug: string,
  templateId: string,
  nowMs?: number,
): SnapshotRecord | null {
  const key = buildSnapshotKey(slug, templateId);
  const raw = safeGetItem(key);
  if (!raw) return null;

  const now = nowMs ?? Date.now();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      safeRemoveItem(key);
      return null;
    }
    const { submittedAt, receipt, seq, answers, files } = parsed;
    if (
      typeof submittedAt !== 'number' ||
      !Number.isFinite(submittedAt) ||
      submittedAt <= 0 ||
      typeof receipt !== 'string' ||
      receipt.trim() === '' ||
      typeof seq !== 'number' ||
      !Number.isFinite(seq) ||
      !isPlainRecord(answers) ||
      !Array.isArray(files) ||
      !files.every(isUploadedFileRefLike)
    ) {
      safeRemoveItem(key);
      return null;
    }
    // Support submittedAt stored either in seconds (< 1e11) or milliseconds
    const submittedMs = submittedAt < 1e11 ? submittedAt * 1000 : submittedAt;
    if (now - submittedMs > SNAPSHOT_TTL_MS) {
      safeRemoveItem(key);
      return null;
    }
    return {
      submittedAt,
      receipt,
      seq,
      answers: { ...answers },
      files: files.map((file) => ({ ...file })),
    };
  } catch {
    safeRemoveItem(key);
    return null;
  }
}

export function saveSubmittedSnapshot(
  slug: string,
  templateId: string,
  snapshot: SnapshotRecord,
): void {
  const submittedMs =
    snapshot.submittedAt < 1e11 ? snapshot.submittedAt * 1000 : snapshot.submittedAt;
  const record: SnapshotRecord = {
    submittedAt: submittedMs,
    receipt: snapshot.receipt,
    seq: snapshot.seq,
    answers: isPlainRecord(snapshot.answers) ? snapshot.answers : {},
    files: Array.isArray(snapshot.files) ? snapshot.files : [],
  };
  safeSetItem(buildSnapshotKey(slug, templateId), JSON.stringify(record));
}

export function clearAllLocalFormCache(slug: string, templateId: string): void {
  clearDraft(slug, templateId);
  safeRemoveItem(buildSnapshotKey(slug, templateId));
}
