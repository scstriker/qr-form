import { validateAndSanitizeZipFileName } from './receipt';

export const MAX_UPLOAD_BYTES = 50_000_000;

const LFH_FIXED_BYTES = 30;
const CDH_FIXED_BYTES = 46;
const EOCD_FIXED_BYTES = 22;
const MIN_NON_EMPTY_ZIP_BYTES = LFH_FIXED_BYTES + CDH_FIXED_BYTES + EOCD_FIXED_BYTES; // 98 bytes
const MIN_TRAILING_CD_AND_EOCD_BYTES = CDH_FIXED_BYTES + EOCD_FIXED_BYTES; // 68 bytes

const TAIL_RING_BUFFER_BYTES = 524_288; // 512 KiB bounded tail buffer
const MAX_EOCD_BACKSCAN_BYTES = 65_557; // 22-byte EOCD + 65,535-byte max comment
const MAX_CENTRAL_DIR_FETCH_BYTES = 4_194_304; // 4 MiB safety ceiling for oversized Central Directory range read
const MAX_TRACKED_LFH_ENTRIES = 65_536;

const SIG_LFH = 0x04034b50; // PK\x03\x04
const SIG_CDH = 0x02014b50; // PK\x01\x02
const SIG_EOCD = 0x06054b50; // PK\x05\x06
const SIG_ZIP64_EOCD = 0x06064b50; // PK\x06\x06
const SIG_ZIP64_LOCATOR = 0x07064b50; // PK\x06\x07
const ZIP64_EXTRA_HEADER_ID = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;

export type UploadValidationStatus = 400 | 411 | 413 | 415;

export class UploadValidationError extends Error {
  public readonly status: UploadValidationStatus;
  public readonly code: string;
  public r2Written: boolean;

  constructor(
    status: UploadValidationStatus,
    code: string,
    message: string,
    r2Written = false,
  ) {
    const normalizedMessage = message.startsWith('错误：') ? message : `错误：${message}`;
    super(normalizedMessage);
    this.name = 'UploadValidationError';
    this.status = status;
    this.code = code;
    this.r2Written = r2Written;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface R2RangeGetObjectLike {
  readonly size?: number;
  readonly body?: ReadableStream<Uint8Array>;
  bytes?: () => Promise<Uint8Array>;
}

export interface StreamUploadBucketLike {
  put(key: string, value: ReadableStream<Uint8Array>, options?: unknown): Promise<unknown>;
  get?: (
    key: string,
    options?: { range?: { offset: number; length: number } },
  ) => Promise<R2RangeGetObjectLike | null>;
}

export interface StreamValidatedUploadParams {
  body: ReadableStream<Uint8Array> | null;
  contentLengthHeader: string | null | undefined;
  contentEncodingHeader?: string | null;
  contentTypeHeader?: string | null;
  fileName?: string | null;
  rawFileNameHeader?: string | null;
  maxBytes?: number;
  r2Key?: string;
  buildR2Key?: (ext: 'zip') => string;
  /** Optional legacy field retained for backward compile compatibility */
  allowedAccept?: readonly string[];
  bucket: StreamUploadBucketLike;
}

export interface StreamValidatedUploadResult {
  r2Key: string;
  mimeType: 'application/zip';
  extension: 'zip';
  sizeBytes: number;
  entryCount: number;
}

interface ObservedLfhSummary {
  flags: number;
  method: number;
  crc32: number;
  compSize: number;
  nameLen: number;
  extraLen: number;
}

interface ParsedCentralDirEntry {
  method: number;
  crc32: number;
  compSize: number;
  nameLen: number;
  localHeaderOffset: number;
}

function readU16LE(buf: Uint8Array, pos: number): number {
  return (buf[pos]! | (buf[pos + 1]! << 8)) >>> 0;
}

function readU32LE(buf: Uint8Array, pos: number): number {
  return (
    (buf[pos]! |
      (buf[pos + 1]! << 8) |
      (buf[pos + 2]! << 16) |
      (buf[pos + 3]! << 24)) >>>
    0
  );
}

function readSafeU64LE(buf: Uint8Array, pos: number): number {
  const low = readU32LE(buf, pos);
  const high = readU32LE(buf, pos + 4);
  if (high > 0x001f_ffff) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：ZIP64 字段超出安全整数范围，压缩包结构无效',
      true,
    );
  }
  return high * 0x1_0000_0000 + low;
}

/**
 * Bounded-memory (< 1 MiB typical, < 2 MiB worst-case) streaming ZIP observer:
 * 1. Keeps a 512 KiB circular tail buffer for EOCD / ZIP64 EOCD / Central Directory;
 * 2. Scans a 30-byte cross-chunk sliding window (zero per-chunk allocations) to index
 *    up to 65,536 `PK\x03\x04` Local File Headers by absolute byte offset;
 * 3. Counts exact streamed byte length.
 */
class BoundedZipStreamObserver {
  public totalStreamed = 0;
  public readonly lfhMap = new Map<number, ObservedLfhSummary>();

  private readonly expectedTotalBytes: number;
  private readonly tailCapacity: number;
  private readonly tailRing: Uint8Array;
  private tailWritePos = 0;
  private tailFilled = 0;

  private readonly carry = new Uint8Array(29);
  private carryLen = 0;
  private readonly boundaryScratch = new Uint8Array(58);

  constructor(expectedTotalBytes: number) {
    this.expectedTotalBytes = expectedTotalBytes;
    this.tailCapacity = Math.min(expectedTotalBytes, TAIL_RING_BUFFER_BYTES);
    this.tailRing = new Uint8Array(this.tailCapacity);
  }

  public push(chunk: Uint8Array): void {
    const len = chunk.byteLength;
    if (len === 0) return;

    const chunkAbsOffset = this.totalStreamed;
    this.scanLfhAcrossChunk(chunk, chunkAbsOffset);
    this.appendTailRing(chunk);
    this.totalStreamed += len;
  }

  public materializeTail(): { tailBytes: Uint8Array; tailStartAbsOffset: number } {
    const tailStartAbsOffset = this.totalStreamed - this.tailFilled;
    if (this.tailFilled < this.tailCapacity) {
      return {
        tailBytes: this.tailRing.subarray(0, this.tailFilled),
        tailStartAbsOffset,
      };
    }
    if (this.tailWritePos === 0) {
      return {
        tailBytes: this.tailRing,
        tailStartAbsOffset,
      };
    }
    const linearized = new Uint8Array(this.tailCapacity);
    const firstPartLen = this.tailCapacity - this.tailWritePos;
    linearized.set(this.tailRing.subarray(this.tailWritePos), 0);
    linearized.set(this.tailRing.subarray(0, this.tailWritePos), firstPartLen);
    return {
      tailBytes: linearized,
      tailStartAbsOffset,
    };
  }

  private appendTailRing(chunk: Uint8Array): void {
    const cap = this.tailCapacity;
    const n = chunk.byteLength;
    if (cap === 0 || n === 0) return;

    if (n >= cap) {
      this.tailRing.set(chunk.subarray(n - cap), 0);
      this.tailWritePos = 0;
      this.tailFilled = cap;
      return;
    }

    const firstCopy = Math.min(n, cap - this.tailWritePos);
    this.tailRing.set(chunk.subarray(0, firstCopy), this.tailWritePos);
    const secondCopy = n - firstCopy;
    if (secondCopy > 0) {
      this.tailRing.set(chunk.subarray(firstCopy), 0);
    }
    this.tailWritePos = (this.tailWritePos + n) % cap;
    this.tailFilled = Math.min(cap, this.tailFilled + n);
  }

  private scanLfhAcrossChunk(chunk: Uint8Array, chunkAbsOffset: number): void {
    const len = chunk.byteLength;

    // 1. Scan 30-byte windows straddling the previous chunk's 29-byte carry and current chunk
    if (this.carryLen > 0 && this.carryLen + len >= LFH_FIXED_BYTES) {
      const takeFromChunk = Math.min(len, 29);
      const boundaryLen = this.carryLen + takeFromChunk;
      this.boundaryScratch.set(this.carry.subarray(0, this.carryLen), 0);
      this.boundaryScratch.set(chunk.subarray(0, takeFromChunk), this.carryLen);

      const maxStart = Math.min(this.carryLen - 1, boundaryLen - LFH_FIXED_BYTES);
      for (let i = 0; i <= maxStart; i++) {
        if (
          this.boundaryScratch[i] === 0x50 &&
          this.boundaryScratch[i + 1] === 0x4b &&
          this.boundaryScratch[i + 2] === 0x03 &&
          this.boundaryScratch[i + 3] === 0x04
        ) {
          this.recordCandidateLfh(
            chunkAbsOffset - this.carryLen + i,
            this.boundaryScratch,
            i,
          );
        }
      }
    }

    // 2. Scan 30-byte windows wholly inside current chunk via native Uint8Array.indexOf
    if (len >= LFH_FIXED_BYTES) {
      let j = 0;
      const maxJ = len - LFH_FIXED_BYTES;
      while (j <= maxJ) {
        const found = chunk.indexOf(0x50, j);
        if (found === -1 || found > maxJ) {
          break;
        }
        if (
          chunk[found + 1] === 0x4b &&
          chunk[found + 2] === 0x03 &&
          chunk[found + 3] === 0x04
        ) {
          this.recordCandidateLfh(chunkAbsOffset + found, chunk, found);
        }
        j = found + 1;
      }
    }

    // 3. Update 29-byte carry in-place without heap allocation
    if (len >= 29) {
      this.carry.set(chunk.subarray(len - 29), 0);
      this.carryLen = 29;
    } else {
      const combined = this.carryLen + len;
      if (combined <= 29) {
        this.carry.set(chunk, this.carryLen);
        this.carryLen = combined;
      } else {
        const keepFromCarry = 29 - len;
        this.carry.copyWithin(0, this.carryLen - keepFromCarry, this.carryLen);
        this.carry.set(chunk, keepFromCarry);
        this.carryLen = 29;
      }
    }
  }

  private recordCandidateLfh(absOffset: number, buf: Uint8Array, pos: number): void {
    if (this.lfhMap.size >= MAX_TRACKED_LFH_ENTRIES) {
      return;
    }
    const nameLen = readU16LE(buf, pos + 26);
    const extraLen = readU16LE(buf, pos + 28);
    if (
      absOffset + LFH_FIXED_BYTES + nameLen + extraLen >
      this.expectedTotalBytes - MIN_TRAILING_CD_AND_EOCD_BYTES
    ) {
      return;
    }
    this.lfhMap.set(absOffset, {
      flags: readU16LE(buf, pos + 6),
      method: readU16LE(buf, pos + 8),
      crc32: readU32LE(buf, pos + 14),
      compSize: readU32LE(buf, pos + 18),
      nameLen,
      extraLen,
    });
  }
}

/**
 * Returns Cloudflare Workers native `FixedLengthStream` on `workerd`, or falls back
 * to a byte-counting `TransformStream<Uint8Array, Uint8Array>` in Node/Vitest that
 * strictly enforces exact `expectedLength` (erroring on overflow or truncation).
 */
export function createFixedLengthStream(
  expectedLength: number,
): TransformStream<Uint8Array, Uint8Array> {
  if (!Number.isSafeInteger(expectedLength) || expectedLength < 0) {
    throw new RangeError(`Invalid FixedLengthStream expectedLength: ${expectedLength}`);
  }

  const NativeFixedLengthStream = (
    globalThis as unknown as {
      FixedLengthStream?: new (len: number) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).FixedLengthStream;

  if (typeof NativeFixedLengthStream === 'function') {
    return new NativeFixedLengthStream(expectedLength);
  }

  let receivedBytes = 0;

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      receivedBytes += chunk.byteLength;
      if (receivedBytes > expectedLength) {
        throw new Error(
          `FixedLengthStream overflow: received ${receivedBytes} bytes, expected ${expectedLength} bytes`,
        );
      }
      if (chunk.byteLength > 0) {
        controller.enqueue(chunk);
      }
    },
    flush() {
      if (receivedBytes < expectedLength) {
        throw new Error(
          `FixedLengthStream truncation: received ${receivedBytes} bytes, expected ${expectedLength} bytes`,
        );
      }
    },
  });
}

async function cancelBodySafely(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (body && !body.locked) {
    await body.cancel().catch(() => {});
  }
}

function formatMaxBytesLabel(maxBytes: number): string {
  if (maxBytes >= 1_000_000 && maxBytes % 1_000_000 === 0) {
    return `${maxBytes / 1_000_000} MB`;
  }
  if (maxBytes >= 1024 * 1024 && maxBytes % (1024 * 1024) === 0) {
    return `${maxBytes / (1024 * 1024)} MiB`;
  }
  return `${maxBytes} 字节`;
}

function parseValidatedContentLength(
  contentLengthHeader: string | null | undefined,
  maxBytes: number,
): number {
  if (contentLengthHeader == null || contentLengthHeader.trim() === '') {
    throw new UploadValidationError(
      411,
      'LENGTH_REQUIRED',
      '错误：缺少 Content-Length 请求头，请重新选择压缩包上传',
      false,
    );
  }

  const trimmed = contentLengthHeader.trim();
  if (/^0+$/.test(trimmed)) {
    throw new UploadValidationError(
      400,
      'EMPTY_FILE',
      '错误：上传文件字节数不能为 0，不能上传空文件',
      false,
    );
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new UploadValidationError(
      411,
      'LENGTH_REQUIRED',
      '错误：Content-Length 请求头必须为有效的十进制正整数',
      false,
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new UploadValidationError(
      411,
      'LENGTH_REQUIRED',
      '错误：Content-Length 请求头超出安全正整数范围',
      false,
    );
  }

  if (parsed > maxBytes) {
    throw new UploadValidationError(
      413,
      'FILE_TOO_LARGE',
      `错误：压缩包超过 ${formatMaxBytesLabel(maxBytes)} 上限，请精简或分卷压缩后重试`,
      false,
    );
  }

  return parsed;
}

async function readCentralDirectoryFromBucketRange(
  bucket: StreamUploadBucketLike,
  r2Key: string,
  centralDirOffset: number,
  centralDirSize: number,
): Promise<Uint8Array> {
  if (typeof bucket.get !== 'function') {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：压缩包中央目录超出内存窗口且无法分段读取核验',
      true,
    );
  }

  const obj = await bucket.get(r2Key, {
    range: { offset: centralDirOffset, length: centralDirSize },
  });
  if (!obj) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：无法读取已上传的压缩包中央目录数据',
      true,
    );
  }

  // Stream bounded slice via getReader() first (handles both ranged R2 streams and unranged mock streams)
  if (obj.body) {
    const firstWindow = new Uint8Array(centralDirSize);
    const reader = obj.body.getReader();
    let firstWritten = 0;
    let extraAfterFirstWindow: Uint8Array | null = null;

    try {
      while (firstWritten < centralDirSize) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const needed = centralDirSize - firstWritten;
          if (value.byteLength <= needed) {
            firstWindow.set(value, firstWritten);
            firstWritten += value.byteLength;
          } else {
            firstWindow.set(value.subarray(0, needed), firstWritten);
            firstWritten = centralDirSize;
            extraAfterFirstWindow = value.subarray(needed);
          }
        }
      }

      if (firstWritten < centralDirSize) {
        throw new UploadValidationError(
          415,
          'INVALID_ZIP_STRUCTURE',
          '错误：压缩包中央目录区间长度不完整，结构校验未通过',
          true,
        );
      }

      if (!extraAfterFirstWindow) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            return firstWindow;
          }
          if (value && value.byteLength > 0) {
            extraAfterFirstWindow = value;
            break;
          }
        }
      }

      // Unranged stream fallback: slice exact [centralDirOffset, centralDirOffset + centralDirSize)
      const out = new Uint8Array(centralDirSize);
      let written = 0;
      if (centralDirOffset < centralDirSize) {
        const overlap = firstWindow.subarray(centralDirOffset, centralDirSize);
        out.set(overlap, 0);
        written = overlap.byteLength;
      }

      let streamPos = centralDirSize;
      const targetEnd = centralDirOffset + centralDirSize;

      const consumeChunk = (chunk: Uint8Array): void => {
        const chunkStart = streamPos;
        const chunkEnd = streamPos + chunk.byteLength;
        streamPos = chunkEnd;
        if (chunkEnd <= centralDirOffset || chunkStart >= targetEnd) {
          return;
        }
        const copyStart = Math.max(0, centralDirOffset - chunkStart);
        const copyEnd = Math.min(chunk.byteLength, targetEnd - chunkStart);
        if (copyEnd > copyStart) {
          const sub = chunk.subarray(copyStart, copyEnd);
          out.set(sub, written);
          written += sub.byteLength;
        }
      };

      if (extraAfterFirstWindow) {
        consumeChunk(extraAfterFirstWindow);
      }

      while (streamPos < targetEnd) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          consumeChunk(value);
        }
      }

      if (streamPos >= targetEnd) {
        await reader.cancel().catch(() => {});
      }

      if (written === centralDirSize) {
        return out;
      }
    } finally {
      reader.releaseLock();
    }
  }

  if (typeof obj.bytes === 'function') {
    const raw = await obj.bytes();
    if (raw.byteLength === centralDirSize) {
      return raw;
    }
    if (raw.byteLength >= centralDirOffset + centralDirSize) {
      return raw.subarray(centralDirOffset, centralDirOffset + centralDirSize);
    }
  }

  throw new UploadValidationError(
    415,
    'INVALID_ZIP_STRUCTURE',
    '错误：压缩包中央目录区间长度不完整，结构校验未通过',
    true,
  );
}

function parseZip64CdhExtra(
  extraBytes: Uint8Array,
  needUncomp: boolean,
  needComp: boolean,
  needOffset: boolean,
  needDisk: boolean,
): {
  compSize?: number;
  localHeaderOffset?: number;
  diskNumberStart?: number;
} {
  let pos = 0;
  const len = extraBytes.byteLength;

  while (pos + 4 <= len) {
    const headerId = readU16LE(extraBytes, pos);
    const dataSize = readU16LE(extraBytes, pos + 2);
    const blockStart = pos + 4;
    const blockEnd = blockStart + dataSize;
    if (blockEnd > len) {
      break;
    }

    if (headerId === ZIP64_EXTRA_HEADER_ID) {
      let fieldCursor = blockStart;
      const result: {
        compSize?: number;
        localHeaderOffset?: number;
        diskNumberStart?: number;
      } = {};

      if (needUncomp) {
        if (fieldCursor + 8 > blockEnd) {
          throw new UploadValidationError(
            415,
            'INVALID_ZIP_STRUCTURE',
            '错误：ZIP64 扩展信息字段长度损坏',
            true,
          );
        }
        readSafeU64LE(extraBytes, fieldCursor);
        fieldCursor += 8;
      }

      if (needComp) {
        if (fieldCursor + 8 > blockEnd) {
          throw new UploadValidationError(
            415,
            'INVALID_ZIP_STRUCTURE',
            '错误：ZIP64 压缩大小字段长度损坏',
            true,
          );
        }
        result.compSize = readSafeU64LE(extraBytes, fieldCursor);
        fieldCursor += 8;
      }

      if (needOffset) {
        if (fieldCursor + 8 > blockEnd) {
          throw new UploadValidationError(
            415,
            'INVALID_ZIP_STRUCTURE',
            '错误：ZIP64 本地文件头偏移字段长度损坏',
            true,
          );
        }
        result.localHeaderOffset = readSafeU64LE(extraBytes, fieldCursor);
        fieldCursor += 8;
      }

      if (needDisk) {
        if (fieldCursor + 4 > blockEnd) {
          throw new UploadValidationError(
            415,
            'INVALID_ZIP_STRUCTURE',
            '错误：ZIP64 分卷号字段长度损坏',
            true,
          );
        }
        result.diskNumberStart = readU32LE(extraBytes, fieldCursor);
      }

      return result;
    }

    pos = blockEnd;
  }

  throw new UploadValidationError(
    415,
    'INVALID_ZIP_STRUCTURE',
    '错误：缺少必需的 ZIP64 扩展信息字段，压缩包结构损坏',
    true,
  );
}

async function verifyZipContainerStructure(params: {
  contentLength: number;
  observer: BoundedZipStreamObserver;
  bucket: StreamUploadBucketLike;
  r2Key: string;
}): Promise<{ entryCount: number }> {
  const { contentLength, observer, bucket, r2Key } = params;
  const { tailBytes, tailStartAbsOffset } = observer.materializeTail();
  const tailLen = tailBytes.byteLength;

  if (tailLen < EOCD_FIXED_BYTES) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：未找到有效的 ZIP 结尾目录记录（EOCD）',
      true,
    );
  }

  // 1. Reverse-scan last <= 65,557 bytes for standard EOCD matching exact file end
  const minEocdRelPos = Math.max(0, tailLen - MAX_EOCD_BACKSCAN_BYTES);
  let eocdRelPos = -1;
  for (let pos = tailLen - EOCD_FIXED_BYTES; pos >= minEocdRelPos; pos--) {
    if (readU32LE(tailBytes, pos) === SIG_EOCD) {
      const commentLen = readU16LE(tailBytes, pos + 20);
      const candidateAbs = tailStartAbsOffset + pos;
      if (candidateAbs + EOCD_FIXED_BYTES + commentLen === contentLength) {
        eocdRelPos = pos;
        break;
      }
    }
  }

  if (eocdRelPos === -1) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：未检测到完整的 ZIP 结尾目录记录，压缩包可能已损坏或被截断',
      true,
    );
  }

  const eocdAbsOffset = tailStartAbsOffset + eocdRelPos;
  const diskNum16 = readU16LE(tailBytes, eocdRelPos + 4);
  const cdDisk16 = readU16LE(tailBytes, eocdRelPos + 6);
  const diskEntries16 = readU16LE(tailBytes, eocdRelPos + 8);
  const totalEntries16 = readU16LE(tailBytes, eocdRelPos + 10);
  const cdSize32 = readU32LE(tailBytes, eocdRelPos + 12);
  const cdOffset32 = readU32LE(tailBytes, eocdRelPos + 16);

  let diskEntries: number;
  let totalEntries: number;
  let centralDirSize: number;
  let centralDirOffset: number;
  let eocdStartAbsOffset: number;

  const usesZip64 =
    diskNum16 === 0xffff ||
    cdDisk16 === 0xffff ||
    diskEntries16 === 0xffff ||
    totalEntries16 === 0xffff ||
    cdSize32 === 0xffffffff ||
    cdOffset32 === 0xffffffff;

  if (!usesZip64) {
    if (diskNum16 !== 0 || cdDisk16 !== 0) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：不支持多卷分片 ZIP 压缩包，请合并为单个 .zip 文件后上传',
        true,
      );
    }
    diskEntries = diskEntries16;
    totalEntries = totalEntries16;
    centralDirSize = cdSize32;
    centralDirOffset = cdOffset32;
    eocdStartAbsOffset = eocdAbsOffset;
  } else {
    if ((diskNum16 !== 0 && diskNum16 !== 0xffff) || (cdDisk16 !== 0 && cdDisk16 !== 0xffff)) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：不支持多卷分片 ZIP64 压缩包，请合并为单个 .zip 文件后上传',
        true,
      );
    }

    const locatorRelPos = eocdRelPos - 20;
    if (locatorRelPos < 0 || readU32LE(tailBytes, locatorRelPos) !== SIG_ZIP64_LOCATOR) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP64 定位记录缺失或签名无效',
        true,
      );
    }

    const zip64EocdDisk = readU32LE(tailBytes, locatorRelPos + 4);
    const zip64EocdAbsOffset = readSafeU64LE(tailBytes, locatorRelPos + 8);
    const totalDisks = readU32LE(tailBytes, locatorRelPos + 16);
    const locatorAbsOffset = tailStartAbsOffset + locatorRelPos;

    if (zip64EocdDisk !== 0 || (totalDisks !== 1 && totalDisks !== 0)) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：不支持多卷分片 ZIP64 压缩包',
        true,
      );
    }

    if (
      zip64EocdAbsOffset < tailStartAbsOffset ||
      zip64EocdAbsOffset + 56 > locatorAbsOffset
    ) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP64 结尾目录记录偏移越界或已损坏',
        true,
      );
    }

    const z64RelPos = zip64EocdAbsOffset - tailStartAbsOffset;
    if (readU32LE(tailBytes, z64RelPos) !== SIG_ZIP64_EOCD) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP64 结尾目录记录签名无效',
        true,
      );
    }

    const z64RemainingBytes = readSafeU64LE(tailBytes, z64RelPos + 4);
    if (
      z64RemainingBytes < 44 ||
      zip64EocdAbsOffset + 12 + z64RemainingBytes !== locatorAbsOffset
    ) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP64 结尾目录记录长度不匹配',
        true,
      );
    }

    const diskNum64 = readU32LE(tailBytes, z64RelPos + 16);
    const cdDisk64 = readU32LE(tailBytes, z64RelPos + 20);
    if (diskNum64 !== 0 || cdDisk64 !== 0) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：不支持多卷分片 ZIP64 压缩包',
        true,
      );
    }

    diskEntries =
      diskEntries16 === 0xffff ? readSafeU64LE(tailBytes, z64RelPos + 24) : diskEntries16;
    totalEntries =
      totalEntries16 === 0xffff ? readSafeU64LE(tailBytes, z64RelPos + 32) : totalEntries16;
    centralDirSize =
      cdSize32 === 0xffffffff ? readSafeU64LE(tailBytes, z64RelPos + 40) : cdSize32;
    centralDirOffset =
      cdOffset32 === 0xffffffff ? readSafeU64LE(tailBytes, z64RelPos + 48) : cdOffset32;
    eocdStartAbsOffset = zip64EocdAbsOffset;
  }

  // 3. Structural invariants on entry count & Central Directory boundaries
  if (
    totalEntries < 1 ||
    totalEntries > MAX_TRACKED_LFH_ENTRIES ||
    diskEntries !== totalEntries ||
    centralDirOffset < LFH_FIXED_BYTES ||
    centralDirSize < CDH_FIXED_BYTES * totalEntries ||
    centralDirSize > MAX_CENTRAL_DIR_FETCH_BYTES ||
    centralDirOffset + centralDirSize !== eocdStartAbsOffset
  ) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：ZIP 中央目录边界或文件条目数校验未通过',
      true,
    );
  }

  // 4. Obtain Central Directory slice (in-memory tail slice if <= 512 KiB window, else R2 range read)
  let cdBytes: Uint8Array;
  if (centralDirOffset >= tailStartAbsOffset) {
    const relStart = centralDirOffset - tailStartAbsOffset;
    cdBytes = tailBytes.subarray(relStart, relStart + centralDirSize);
  } else {
    cdBytes = await readCentralDirectoryFromBucketRange(
      bucket,
      r2Key,
      centralDirOffset,
      centralDirSize,
    );
  }

  if (cdBytes.byteLength !== centralDirSize) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：ZIP 中央目录字节长度不匹配',
      true,
    );
  }

  const entries: ParsedCentralDirEntry[] = [];
  let cursor = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + CDH_FIXED_BYTES > centralDirSize) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 中央目录条目被截断',
        true,
      );
    }

    if (readU32LE(cdBytes, cursor) !== SIG_CDH) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 中央目录条目签名无效',
        true,
      );
    }

    const method = readU16LE(cdBytes, cursor + 10);
    const crc32 = readU32LE(cdBytes, cursor + 16);
    const compSize32 = readU32LE(cdBytes, cursor + 20);
    const uncompSize32 = readU32LE(cdBytes, cursor + 24);
    const nameLen = readU16LE(cdBytes, cursor + 28);
    const extraLen = readU16LE(cdBytes, cursor + 30);
    const commentLen = readU16LE(cdBytes, cursor + 32);
    const diskStart16 = readU16LE(cdBytes, cursor + 34);
    const localOffset32 = readU32LE(cdBytes, cursor + 42);

    const recordEnd = cursor + CDH_FIXED_BYTES + nameLen + extraLen + commentLen;
    if (recordEnd > centralDirSize) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 中央目录可变长字段越界',
        true,
      );
    }

    let compSize = compSize32;
    let localHeaderOffset = localOffset32;
    let diskStart = diskStart16;

    const needUncomp64 = uncompSize32 === 0xffffffff;
    const needComp64 = compSize32 === 0xffffffff;
    const needOffset64 = localOffset32 === 0xffffffff;
    const needDisk64 = diskStart16 === 0xffff;

    if (needUncomp64 || needComp64 || needOffset64 || needDisk64) {
      const extraStart = cursor + CDH_FIXED_BYTES + nameLen;
      const extraSlice = cdBytes.subarray(extraStart, extraStart + extraLen);
      const z64 = parseZip64CdhExtra(
        extraSlice,
        needUncomp64,
        needComp64,
        needOffset64,
        needDisk64,
      );
      if (needComp64 && z64.compSize !== undefined) {
        compSize = z64.compSize;
      }
      if (needOffset64 && z64.localHeaderOffset !== undefined) {
        localHeaderOffset = z64.localHeaderOffset;
      }
      if (needDisk64 && z64.diskNumberStart !== undefined) {
        diskStart = z64.diskNumberStart;
      }
    }

    if (diskStart !== 0) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：不支持多卷分片条目，请上传单卷 .zip 压缩包',
        true,
      );
    }

    entries.push({
      method,
      crc32,
      compSize,
      nameLen,
      localHeaderOffset,
    });

    cursor = recordEnd;
  }

  if (entries.length !== totalEntries || cursor !== centralDirSize) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：ZIP 中央目录实际条目与声明大小不一致',
      true,
    );
  }

  // 5. Sort by localHeaderOffset ascending and cross-verify against streamed LFH table
  entries.sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);

  if (entries[0]!.localHeaderOffset !== 0) {
    throw new UploadValidationError(
      415,
      'INVALID_ZIP_STRUCTURE',
      '错误：ZIP 首个本地文件头偏移不为 0，压缩包包含非法前置数据',
      true,
    );
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const lfh = observer.lfhMap.get(entry.localHeaderOffset);
    if (!lfh) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 中央目录指向的本地文件头不存在或签名损坏',
        true,
      );
    }

    if (lfh.method !== entry.method || lfh.nameLen !== entry.nameLen) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 本地文件头与中央目录元数据不一致',
        true,
      );
    }

    const hasDataDescriptor = (lfh.flags & FLAG_DATA_DESCRIPTOR) !== 0;
    if (!hasDataDescriptor) {
      const compMatches =
        lfh.compSize === entry.compSize ||
        (lfh.compSize === 0xffffffff && lfh.extraLen >= 20);
      if (lfh.crc32 !== entry.crc32 || !compMatches) {
        throw new UploadValidationError(
          415,
          'INVALID_ZIP_STRUCTURE',
          '错误：ZIP 本地文件头与中央目录 CRC32 或压缩大小不一致',
          true,
        );
      }
    }

    const minEntryEnd =
      entry.localHeaderOffset +
      LFH_FIXED_BYTES +
      lfh.nameLen +
      lfh.extraLen +
      entry.compSize +
      (hasDataDescriptor ? 12 : 0);
    const nextOffset =
      i + 1 < entries.length ? entries[i + 1]!.localHeaderOffset : centralDirOffset;

    if (minEntryEnd > nextOffset) {
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_STRUCTURE',
        '错误：ZIP 条目数据区间重叠或超出中央目录起始位置',
        true,
      );
    }
  }

  return { entryCount: totalEntries };
}

/**
 * Streams a validated <= 50 MB authentic `.zip` container directly into R2 via
 * `FixedLengthStream` with bounded memory (< 2 MiB) and zero whole-file buffering,
 * verifying LFH prefix before R2 write and full EOCD + Central Directory integrity after write.
 */
export async function streamValidatedUploadToR2(
  params: StreamValidatedUploadParams,
): Promise<StreamValidatedUploadResult> {
  const {
    body,
    contentLengthHeader,
    contentEncodingHeader,
    contentTypeHeader,
    fileName,
    rawFileNameHeader,
    maxBytes = MAX_UPLOAD_BYTES,
    r2Key: explicitR2Key,
    buildR2Key,
    bucket,
  } = params;

  try {
    // 1. Pre-check HTTP Content-Encoding & multipart rejection (r2Written = false)
    if (
      contentEncodingHeader != null &&
      contentEncodingHeader.trim() !== '' &&
      contentEncodingHeader.trim().toLowerCase() !== 'identity'
    ) {
      throw new UploadValidationError(
        415,
        'UNSUPPORTED_CONTENT_ENCODING',
        '错误：不支持带压缩编码的上传请求，请直接发送原始二进制流',
        false,
      );
    }

    if (
      contentTypeHeader != null &&
      contentTypeHeader.trim().toLowerCase().startsWith('multipart/form-data')
    ) {
      throw new UploadValidationError(
        415,
        'MULTIPART_NOT_SUPPORTED',
        '错误：上传接口不接受 multipart/form-data，请直接发送原始二进制文件流',
        false,
      );
    }

    // 2. Pre-check Content-Length (411 / 400 EMPTY_FILE / 413 FILE_TOO_LARGE)
    const contentLength = parseValidatedContentLength(contentLengthHeader, maxBytes);

    // 3. Optional filename extension pre-check (r2Written = false)
    if (rawFileNameHeader !== undefined && rawFileNameHeader !== null) {
      const check = validateAndSanitizeZipFileName(rawFileNameHeader);
      if (!check.valid) {
        throw new UploadValidationError(415, 'UNSUPPORTED_MEDIA_TYPE', check.error, false);
      }
    }
    if (fileName !== undefined && fileName !== null) {
      const check = validateAndSanitizeZipFileName(fileName);
      if (!check.valid) {
        throw new UploadValidationError(415, 'UNSUPPORTED_MEDIA_TYPE', check.error, false);
      }
    }

    // 4. Minimum valid non-empty ZIP size: 1 LFH(30B) + 1 CDH(46B) + 1 EOCD(22B) = 98 bytes
    if (contentLength < MIN_NON_EMPTY_ZIP_BYTES) {
      throw new UploadValidationError(
        415,
        'EMPTY_OR_INVALID_ZIP',
        '错误：压缩包为空或体积不足合法 ZIP 最小结构长度',
        false,
      );
    }

    if (!body) {
      throw new UploadValidationError(
        400,
        'EMPTY_BODY',
        '错误：请求体为空，未接收到文件数据',
        false,
      );
    }

    const r2Key = explicitR2Key ?? buildR2Key?.('zip');
    if (!r2Key) {
      throw new Error('streamValidatedUploadToR2 requires either r2Key or buildR2Key');
    }

    // 5. Sniff first 30 bytes (first Local File Header) across arbitrary chunk sizes BEFORE writing R2
    const reader = body.getReader();
    const prefixChunks: Uint8Array[] = [];
    let prefixLength = 0;
    let streamEnded = false;

    try {
      while (prefixLength < LFH_FIXED_BYTES) {
        const { done, value } = await reader.read();
        if (done) {
          streamEnded = true;
          break;
        }
        if (value && value.byteLength > 0) {
          prefixChunks.push(value);
          prefixLength += value.byteLength;
          if (prefixLength > contentLength) {
            await reader.cancel().catch(() => {});
            streamEnded = true;
            throw new UploadValidationError(
              400,
              'CONTENT_LENGTH_MISMATCH',
              '错误：实际上传字节数超出声明长度，请重新上传',
              false,
            );
          }
        }
      }

      if (prefixLength < LFH_FIXED_BYTES || (streamEnded && prefixLength < contentLength)) {
        throw new UploadValidationError(
          400,
          'CONTENT_LENGTH_MISMATCH',
          '错误：实际上传字节数少于声明长度，网络传输中断，请重试',
          false,
        );
      }
    } catch (err) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw err;
    }

    // Extract exact first 30 bytes without merging oversized first chunks
    let first30: Uint8Array;
    if (prefixChunks.length === 1 && prefixChunks[0]!.byteLength >= LFH_FIXED_BYTES) {
      first30 = prefixChunks[0]!.subarray(0, LFH_FIXED_BYTES);
    } else {
      first30 = new Uint8Array(LFH_FIXED_BYTES);
      let copied = 0;
      for (const chunk of prefixChunks) {
        const take = Math.min(chunk.byteLength, LFH_FIXED_BYTES - copied);
        first30.set(chunk.subarray(0, take), copied);
        copied += take;
        if (copied >= LFH_FIXED_BYTES) break;
      }
    }

    if (readU32LE(first30, 0) !== SIG_LFH) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw new UploadValidationError(
        415,
        'INVALID_ZIP_SIGNATURE',
        '错误：文件头校验未通过，仅允许上传真实的 .zip 格式压缩包',
        false,
      );
    }

    const firstFileNameLen = readU16LE(first30, 26);
    const firstExtraFieldLen = readU16LE(first30, 28);
    if (
      LFH_FIXED_BYTES + firstFileNameLen + firstExtraFieldLen >
      contentLength - MIN_TRAILING_CD_AND_EOCD_BYTES
    ) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw new UploadValidationError(
        415,
        'CORRUPT_ZIP_HEADER',
        '错误：ZIP 首条本地文件头长度字段损坏或越界',
        false,
      );
    }

    // 6. Enter R2 streaming write phase (from this point onward any UploadValidationError has r2Written = true)
    const observer = new BoundedZipStreamObserver(contentLength);
    const { readable, writable } = createFixedLengthStream(contentLength);

    let lengthMismatchError = null as UploadValidationError | null;
    let independentPutError = null as unknown;

    const pumpToFixedStream = async (): Promise<void> => {
      const writer = writable.getWriter();
      writer.closed.catch(() => {});

      try {
        for (const chunk of prefixChunks) {
          observer.push(chunk);
          await writer.write(chunk);
        }
        // Release prefix chunk references immediately so large initial chunks are GC-eligible
        prefixChunks.length = 0;

        while (!streamEnded) {
          const { done, value } = await reader.read();
          if (done) {
            streamEnded = true;
            break;
          }
          if (value && value.byteLength > 0) {
            observer.push(value);
            if (observer.totalStreamed > contentLength) {
              lengthMismatchError = new UploadValidationError(
                400,
                'CONTENT_LENGTH_MISMATCH',
                '错误：实际上传字节数超出声明长度，请重新上传',
                true,
              );
            }
            await writer.write(value);
            if (lengthMismatchError) {
              throw lengthMismatchError;
            }
          }
        }

        if (observer.totalStreamed !== contentLength) {
          lengthMismatchError = new UploadValidationError(
            400,
            'CONTENT_LENGTH_MISMATCH',
            '错误：实际上传字节数少于声明长度，网络传输中断，请重试',
            true,
          );
        }

        await writer.close();
        if (lengthMismatchError) {
          throw lengthMismatchError;
        }
      } catch (err) {
        if (err instanceof UploadValidationError) {
          err.r2Written = true;
        }
        const effectiveError = lengthMismatchError ?? err;
        if (!streamEnded) {
          await reader.cancel().catch(() => {});
          streamEnded = true;
        }
        await writer.abort(effectiveError).catch(() => {});
        throw effectiveError;
      } finally {
        writer.releaseLock();
        reader.releaseLock();
      }
    };

    const putToBucket = async (): Promise<void> => {
      try {
        await bucket.put(r2Key, readable, {
          httpMetadata: { contentType: 'application/zip' },
        });
        if (!readable.locked) {
          const drainReader = readable.getReader();
          try {
            while (true) {
              const { done } = await drainReader.read();
              if (done) break;
            }
          } finally {
            drainReader.releaseLock();
          }
        }
      } catch (err) {
        if (err instanceof UploadValidationError) {
          err.r2Written = true;
        }
        if (!lengthMismatchError) {
          independentPutError = err;
        }
        if (!readable.locked) {
          await readable.cancel(err).catch(() => {});
        }
        throw err;
      }
    };

    const [pumpOutcome, putOutcome] = await Promise.all([
      pumpToFixedStream().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      putToBucket().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    ]);

    if (lengthMismatchError) {
      lengthMismatchError.r2Written = true;
      throw lengthMismatchError;
    }
    if (!putOutcome.ok && independentPutError !== null && pumpOutcome.ok) {
      throw putOutcome.error;
    }
    if (!pumpOutcome.ok) {
      if (
        !putOutcome.ok &&
        independentPutError !== null &&
        !(pumpOutcome.error instanceof UploadValidationError)
      ) {
        throw independentPutError;
      }
      throw pumpOutcome.error;
    }
    if (!putOutcome.ok) {
      throw putOutcome.error;
    }

    // 7. Closed-loop EOCD + Central Directory + LFH cross-verification (any failure sets r2Written = true)
    const { entryCount } = await verifyZipContainerStructure({
      contentLength,
      observer,
      bucket,
      r2Key,
    });

    return {
      r2Key,
      mimeType: 'application/zip',
      extension: 'zip',
      sizeBytes: contentLength,
      entryCount,
    };
  } catch (err) {
    await cancelBodySafely(body);
    throw err;
  }
}
