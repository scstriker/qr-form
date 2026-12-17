const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECEIPT_RANDOM_CHARS = 10;
const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_FILENAME_UTF8_BYTES = 180;
const MAX_PRESERVED_EXTENSION_UTF8_BYTES = 24;
const DEFAULT_FALLBACK_FILENAME = 'attachment';
const DEFAULT_FALLBACK_ZIP_FILENAME = 'attachment.zip';
const ZIP_EXTENSION_BYTES = 4; // ".zip"
const ZIP_ONLY_ERROR_MESSAGE = '错误：仅允许上传 .zip 格式压缩包';

export type ZipFileNameValidationResult =
  | { valid: true; sanitizedName: string }
  | { valid: false; error: string };

interface ShanghaiDateParts {
  yyyy: string;
  yy: string;
  mm: string;
  dd: string;
}

export function getShanghaiDateParts(nowMs?: number): ShanghaiDateParts {
  const epochMs = nowMs === undefined ? Date.now() : nowMs;
  if (!Number.isFinite(epochMs)) {
    throw new RangeError(`Invalid timestamp: ${epochMs}`);
  }

  const shifted = new Date(epochMs + SHANGHAI_UTC_OFFSET_MS);
  const fullYear = shifted.getUTCFullYear();
  const yyyy = String(fullYear).padStart(4, '0');
  const yy = yyyy.slice(-2);
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');

  return { yyyy, yy, mm, dd };
}

/**
 * Generates receipt `F{YYMMDD}-{10 Crockford Base32 chars}` anchored to `Asia/Shanghai` (`UTC+8`).
 */
export function generateReceipt(nowMs?: number): string {
  const { yy, mm, dd } = getShanghaiDateParts(nowMs);
  const randomBytes = new Uint8Array(RECEIPT_RANDOM_CHARS);
  crypto.getRandomValues(randomBytes);

  let suffix = '';
  for (let i = 0; i < RECEIPT_RANDOM_CHARS; i++) {
    const byte = randomBytes[i] ?? 0;
    suffix += CROCKFORD_BASE32_ALPHABET.charAt(byte & 0x1f);
  }

  return `F${yy}${mm}${dd}-${suffix}`;
}

/**
 * Computes lowercase hexadecimal SHA-256 digest of exact UTF-8 string bytes or Uint8Array.
 */
export async function sha256Hex(rawText: string | Uint8Array): Promise<string> {
  const bytes = typeof rawText === 'string' ? new TextEncoder().encode(rawText) : rawText;

  const exactBuffer: ArrayBuffer =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer
      : bytes.slice().buffer;

  const digestBuffer = await crypto.subtle.digest('SHA-256', exactBuffer);
  const digestBytes = new Uint8Array(digestBuffer);

  let hex = '';
  for (let i = 0; i < digestBytes.byteLength; i++) {
    const b = digestBytes[i] ?? 0;
    hex += b.toString(16).padStart(2, '0');
  }
  return hex;
}

function safeDecodeUriComponentOnce(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input.replace(/(?:%[0-9A-Fa-f]{2})+/g, (encodedRun) => {
      try {
        return decodeURIComponent(encodedRun);
      } catch {
        return encodedRun;
      }
    });
  }
}

function truncateUtf8ByCodePoints(
  text: string,
  maxBytes: number,
  encoder: TextEncoder,
): string {
  if (maxBytes <= 0) return '';
  let result = '';
  let usedBytes = 0;

  for (const codePointChar of text) {
    const charBytes = encoder.encode(codePointChar).byteLength;
    if (usedBytes + charBytes > maxBytes) {
      break;
    }
    result += codePointChar;
    usedBytes += charBytes;
  }

  return result;
}

/**
 * Decodes `X-File-Name` safely, strips path components and control/illegal chars,
 * and truncates cleanly on UTF-8 boundary to `<= 180` bytes while preserving extension.
 */
export function decodeAndSanitizeFileName(rawHeader: string | null | undefined): string {
  if (rawHeader == null || rawHeader === '') {
    return DEFAULT_FALLBACK_FILENAME;
  }

  const decoded = safeDecodeUriComponentOnce(rawHeader);
  // eslint-disable-next-line no-control-regex
  const withoutControls = decoded.replace(/[\u0000-\u001f\u007f]/g, '');
  const withoutTrailingSlashes = withoutControls.replace(/[/\\]+$/g, '');
  const basename = withoutTrailingSlashes.split(/[/\\]+/).pop() ?? '';

  const sanitized = basename
    .replace(/[:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (sanitized === '' || /^\.+$/.test(sanitized)) {
    return DEFAULT_FALLBACK_FILENAME;
  }

  const encoder = new TextEncoder();
  if (encoder.encode(sanitized).byteLength <= MAX_FILENAME_UTF8_BYTES) {
    return sanitized;
  }

  const lastDotIndex = sanitized.lastIndexOf('.');
  if (lastDotIndex > 0) {
    const extPart = sanitized.slice(lastDotIndex);
    const extBytes = encoder.encode(extPart).byteLength;
    if (
      extPart.length >= 2 &&
      extBytes <= MAX_PRESERVED_EXTENSION_UTF8_BYTES &&
      !/\s/.test(extPart)
    ) {
      const stem = sanitized.slice(0, lastDotIndex);
      const stemBudget = MAX_FILENAME_UTF8_BYTES - extBytes;
      const truncatedStem = truncateUtf8ByCodePoints(stem, stemBudget, encoder).trimEnd();
      if (truncatedStem !== '' && !/^\.+$/.test(truncatedStem)) {
        return `${truncatedStem}${extPart}`;
      }
    }
  }

  const truncated = truncateUtf8ByCodePoints(sanitized, MAX_FILENAME_UTF8_BYTES, encoder).trim();
  if (truncated === '' || /^\.+$/.test(truncated)) {
    return DEFAULT_FALLBACK_FILENAME;
  }
  return truncated;
}

/**
 * Validates that the raw upload filename (supporting `encodeURIComponent`) exists and ends
 * strictly with `.zip` (case-insensitive), then strips control/path/Windows-illegal characters
 * and truncates UTF-8 byte length to `<= 180` bytes while preserving the `.zip` suffix.
 */
export function validateAndSanitizeZipFileName(
  rawHeader: string | null | undefined,
): ZipFileNameValidationResult {
  if (rawHeader == null || rawHeader.trim() === '') {
    return { valid: false, error: ZIP_ONLY_ERROR_MESSAGE };
  }

  const decoded = safeDecodeUriComponentOnce(rawHeader);
  // eslint-disable-next-line no-control-regex
  const withoutControls = decoded.replace(/[\u0000-\u001f\u007f]/g, '');
  const rawBasename = (withoutControls.split(/[/\\]/).pop() ?? '').trim();

  if (rawBasename.length <= ZIP_EXTENSION_BYTES || !/\.zip$/i.test(rawBasename)) {
    return { valid: false, error: ZIP_ONLY_ERROR_MESSAGE };
  }

  const rawStem = rawBasename.slice(0, -ZIP_EXTENSION_BYTES);
  const sanitizedStem = rawStem
    .replace(/[:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (sanitizedStem === '' || /^\.+$/.test(sanitizedStem)) {
    return { valid: true, sanitizedName: DEFAULT_FALLBACK_ZIP_FILENAME };
  }

  const encoder = new TextEncoder();
  const maxStemBytes = MAX_FILENAME_UTF8_BYTES - ZIP_EXTENSION_BYTES;

  if (encoder.encode(sanitizedStem).byteLength <= maxStemBytes) {
    return { valid: true, sanitizedName: `${sanitizedStem}.zip` };
  }

  const truncatedStem = truncateUtf8ByCodePoints(sanitizedStem, maxStemBytes, encoder).trimEnd();
  if (truncatedStem === '' || /^\.+$/.test(truncatedStem)) {
    return { valid: true, sanitizedName: DEFAULT_FALLBACK_ZIP_FILENAME };
  }

  return { valid: true, sanitizedName: `${truncatedStem}.zip` };
}

export function buildR2ObjectKey(fileId: string, ext: string, nowMs?: number): string {
  const cleanFileId = fileId.trim();
  if (!cleanFileId || /[/\\]/.test(cleanFileId)) {
    throw new Error(`Invalid fileId for R2 object key: ${fileId}`);
  }

  const cleanExt = ext.trim().replace(/^\.+/, '').toLowerCase();
  if (!cleanExt || /[/\\]/.test(cleanExt)) {
    throw new Error(`Invalid file extension for R2 object key: ${ext}`);
  }

  const { yyyy, mm } = getShanghaiDateParts(nowMs);
  return `uploads/${yyyy}-${mm}/${cleanFileId}.${cleanExt}`;
}
