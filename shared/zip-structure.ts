/**
 * ITEIForm — 前后端同构、有界内存真实 ZIP 容器结构校验模块
 *
 * 严格遵循 PKWARE APPNOTE.TXT (ZIP / ZIP64) 容器规范：
 * - 单文件硬上限 10,000,000 字节（十进制 10 MB，仅约束新上传）；
 * - 只校验外层真实 ZIP 容器结构完整性（扩展名 + LFH + EOCD/ZIP64 + 中央目录 + 偏移边界与 LFH 一致性）；
 * - 不限制压缩包内文件类型、嵌套格式或包内条目是否加密，不解压或执行包内任何文件；
 * - 流式上传（StreamingZipValidator）与浏览器端（validateZipBlob）全程保持 < 2 MB 有界内存，严禁整包缓冲。
 */

export const ZIP_MAX_SINGLE_FILE_BYTES = 10_000_000 as const;

export type ZipStructureErrorCode =
  | 'INVALID_EXTENSION'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'NOT_ZIP_HEADER'
  | 'EMPTY_ARCHIVE'
  | 'MISSING_EOCD'
  | 'CORRUPT_CENTRAL_DIR'
  | 'LFH_MISMATCH';

export interface ZipStructureCheckResult {
  valid: boolean;
  code?: ZipStructureErrorCode;
  error?: string;
  entryCount?: number;
}

const SIG_LFH = 0x04034b50; // PK\x03\x04
const SIG_CDFH = 0x02014b50; // PK\x01\x02
const SIG_EOCD = 0x06054b50; // PK\x05\x06
const SIG_ZIP64_EOCD = 0x06064b50; // PK\x06\x06
const SIG_ZIP64_LOCATOR = 0x07064b50; // PK\x06\x07

const LFH_FIXED_SIZE = 30;
const CDFH_FIXED_SIZE = 46;
const EOCD_FIXED_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_MIN_SIZE = 56;
const MAX_EOCD_COMMENT_LENGTH = 0xffff; // 65,535
const MAX_EOCD_SEARCH_SPAN = MAX_EOCD_COMMENT_LENGTH + EOCD_FIXED_SIZE; // 65,557

const STREAM_HEAD_CAPTURE_BYTES = 64;
const STREAM_TAIL_RING_BYTES = 524_288; // 512 KiB bounded ring buffer
const BLOB_HEAD_SLICE_BYTES = 64;
const BLOB_TAIL_SLICE_BYTES = 589_824; // 576 KiB (512 KiB + 64 KiB comment headroom)
const MAX_EXTERNAL_CENTRAL_DIR_BYTES = 4 * 1024 * 1024; // 4 MiB hard cap for huge entry counts
const MAX_RECORDED_LFH_CANDIDATES = 65_536;
const BLOB_FULL_LFH_CHECK_THRESHOLD = 512;

const FLAG_DATA_DESCRIPTOR = 0x0008;
const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffff;

interface LfhHeaderSummary {
  flags: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  fileNameLength: number;
  extraFieldLength: number;
}

interface ParsedEocdInfo {
  eocdOffset: number;
  eocdAreaStartOffset: number;
  totalEntries: number;
  centralDirSize: number;
  centralDirOffset: number;
}

interface CentralDirEntryInfo {
  flags: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  fileNameLength: number;
  localHeaderOffset: number;
}

function fail(code: ZipStructureErrorCode, error: string): ZipStructureCheckResult {
  return {
    valid: false,
    code,
    error: error.startsWith('错误：') ? error : `错误：${error}`,
  };
}

function formatByteLimit(maxBytes: number): string {
  if (maxBytes >= 1_000_000 && maxBytes % 1_000_000 === 0) {
    return `${maxBytes / 1_000_000} MB`;
  }
  return `${maxBytes} 字节`;
}

function readUint16LE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! | (buf[offset + 1]! << 8)) >>> 0;
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

/**
 * Reads an unsigned 64-bit little-endian integer as a JS safe integer,
 * returning `null` if it exceeds `Number.MAX_SAFE_INTEGER`.
 */
function readSafeUint64LE(buf: Uint8Array, offset: number): number | null {
  const low = readUint32LE(buf, offset);
  const high = readUint32LE(buf, offset + 4);
  const value = high * 0x1_0000_0000 + low;
  if (!Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

/**
 * Checks whether `fileName` has a strict `.zip` extension (case-insensitive)
 * with a non-empty stem and no null-byte injection.
 */
export function hasValidZipExtension(fileName: string): boolean {
  if (typeof fileName !== 'string' || fileName.includes('\u0000')) {
    return false;
  }
  const trimmed = fileName.trim();
  if (trimmed === '') {
    return false;
  }
  const basename = trimmed.split(/[/\\]+/).pop() ?? '';
  if (basename.length <= 4) {
    return false;
  }
  return basename.toLowerCase().endsWith('.zip');
}

/**
 * Inspects the first bytes at offset 0 of the candidate file.
 * Distinguishes empty 22-byte ZIPs (`PK\x05\x06` at offset 0 -> `EMPTY_ARCHIVE`)
 * from non-ZIP files (`NOT_ZIP_HEADER`).
 */
function checkInitialHeaderSignature(headBytes: Uint8Array): ZipStructureCheckResult | null {
  if (headBytes.byteLength < 4) {
    return fail('NOT_ZIP_HEADER', '错误：文件不是合法的 ZIP 压缩包，请检查文件格式');
  }
  const sig = readUint32LE(headBytes, 0);
  if (sig === SIG_EOCD || sig === SIG_ZIP64_EOCD) {
    return fail('EMPTY_ARCHIVE', '错误：压缩包为空（不含任何文件），请放入材料后重新打包上传');
  }
  if (sig !== SIG_LFH) {
    return fail(
      'NOT_ZIP_HEADER',
      '错误：文件头不是合法的 ZIP 格式，请勿直接将其他格式文件改名为 .zip',
    );
  }
  return null;
}

function parseLfhSummaryAt(buf: Uint8Array, offset: number): LfhHeaderSummary | null {
  if (offset < 0 || offset + LFH_FIXED_SIZE > buf.byteLength) {
    return null;
  }
  if (readUint32LE(buf, offset) !== SIG_LFH) {
    return null;
  }
  return {
    flags: readUint16LE(buf, offset + 6),
    compressionMethod: readUint16LE(buf, offset + 8),
    crc32: readUint32LE(buf, offset + 14),
    compressedSize: readUint32LE(buf, offset + 18),
    uncompressedSize: readUint32LE(buf, offset + 22),
    fileNameLength: readUint16LE(buf, offset + 26),
    extraFieldLength: readUint16LE(buf, offset + 28),
  };
}

/**
 * Scans backward up to `65535 + 22` bytes from the end of `tailBytes` to locate a
 * length-consistent Standard EOCD (`eocdOffset + 22 + commentLength === totalBytes`).
 * Returns the local index inside `tailBytes`, or `-1` if absent.
 */
function findEocdLocalOffset(
  tailBytes: Uint8Array,
  tailStartOffset: number,
  totalBytes: number,
): number {
  if (totalBytes < EOCD_FIXED_SIZE || tailBytes.byteLength < EOCD_FIXED_SIZE) {
    return -1;
  }
  const minSearchPos = Math.max(0, tailBytes.byteLength - MAX_EOCD_SEARCH_SPAN);
  for (let pos = tailBytes.byteLength - EOCD_FIXED_SIZE; pos >= minSearchPos; pos--) {
    if (
      tailBytes[pos] === 0x50 &&
      tailBytes[pos + 1] === 0x4b &&
      tailBytes[pos + 2] === 0x05 &&
      tailBytes[pos + 3] === 0x06
    ) {
      const commentLength = readUint16LE(tailBytes, pos + 20);
      const candidateAbsOffset = tailStartOffset + pos;
      if (candidateAbsOffset + EOCD_FIXED_SIZE + commentLength === totalBytes) {
        return pos;
      }
    }
  }
  return -1;
}

/**
 * Validates parsed Standard EOCD (and optional ZIP64 Locator + ZIP64 EOCD bytes).
 */
function resolveAndValidateEocdRecords(
  tailBytes: Uint8Array,
  foundLocalPos: number,
  eocdOffset: number,
  locatorBytes: Uint8Array | null,
  z64RecordBytes: Uint8Array | null,
  z64EocdOffset: number | null,
): { ok: true; info: ParsedEocdInfo } | { ok: false; result: ZipStructureCheckResult } {
  const stdDiskNumber = readUint16LE(tailBytes, foundLocalPos + 4);
  const stdCdDisk = readUint16LE(tailBytes, foundLocalPos + 6);
  const stdDiskEntries = readUint16LE(tailBytes, foundLocalPos + 8);
  const stdTotalEntries = readUint16LE(tailBytes, foundLocalPos + 10);
  const stdCdSize = readUint32LE(tailBytes, foundLocalPos + 12);
  const stdCdOffset = readUint32LE(tailBytes, foundLocalPos + 16);

  let diskNumber = stdDiskNumber;
  let centralDirDisk = stdCdDisk;
  let diskEntries = stdDiskEntries;
  let totalEntries = stdTotalEntries;
  let centralDirSize = stdCdSize;
  let centralDirOffset = stdCdOffset;
  let eocdAreaStartOffset = eocdOffset;

  if (locatorBytes !== null) {
    const locatorOffset = eocdOffset - ZIP64_LOCATOR_SIZE;
    const z64EocdDisk = readUint32LE(locatorBytes, 4);
    const z64TotalDisks = readUint32LE(locatorBytes, 16);

    if (z64EocdDisk !== 0 || (z64TotalDisks !== 0 && z64TotalDisks !== 1)) {
      return {
        ok: false,
        result: fail(
          'CORRUPT_CENTRAL_DIR',
          '错误：不支持分卷或多盘 ZIP64 压缩包，请合并为单文件上传',
        ),
      };
    }

    if (
      z64EocdOffset === null ||
      z64EocdOffset < 0 ||
      z64EocdOffset + ZIP64_EOCD_MIN_SIZE > locatorOffset ||
      !z64RecordBytes ||
      readUint32LE(z64RecordBytes, 0) !== SIG_ZIP64_EOCD
    ) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 目录结束记录签名或偏移无效，压缩包已损坏'),
      };
    }

    const z64RemainingSize = readSafeUint64LE(z64RecordBytes, 4);
    if (
      z64RemainingSize === null ||
      z64RemainingSize < 44 ||
      z64EocdOffset + 12 + z64RemainingSize !== locatorOffset
    ) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 目录结束记录长度不一致，压缩包已损坏'),
      };
    }

    const z64DiskNum = readUint32LE(z64RecordBytes, 16);
    const z64CdDisk = readUint32LE(z64RecordBytes, 20);
    const z64DiskEntries = readSafeUint64LE(z64RecordBytes, 24);
    const z64TotalEntries = readSafeUint64LE(z64RecordBytes, 32);
    const z64CdSize = readSafeUint64LE(z64RecordBytes, 40);
    const z64CdOffset = readSafeUint64LE(z64RecordBytes, 48);

    if (
      z64DiskEntries === null ||
      z64TotalEntries === null ||
      z64CdSize === null ||
      z64CdOffset === null
    ) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 目录元数据溢出或损坏'),
      };
    }

    if (
      (stdDiskNumber !== UINT16_MAX && stdDiskNumber !== z64DiskNum) ||
      (stdCdDisk !== UINT16_MAX && stdCdDisk !== z64CdDisk) ||
      (stdDiskEntries !== UINT16_MAX && stdDiskEntries !== z64DiskEntries) ||
      (stdTotalEntries !== UINT16_MAX && stdTotalEntries !== z64TotalEntries) ||
      (stdCdSize !== UINT32_MAX && stdCdSize !== z64CdSize) ||
      (stdCdOffset !== UINT32_MAX && stdCdOffset !== z64CdOffset)
    ) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 与标准目录结束记录元数据冲突'),
      };
    }

    diskNumber = z64DiskNum;
    centralDirDisk = z64CdDisk;
    diskEntries = z64DiskEntries;
    totalEntries = z64TotalEntries;
    centralDirSize = z64CdSize;
    centralDirOffset = z64CdOffset;
    eocdAreaStartOffset = z64EocdOffset;
  } else if (
    stdDiskNumber === UINT16_MAX ||
    stdCdDisk === UINT16_MAX ||
    stdDiskEntries === UINT16_MAX ||
    stdTotalEntries === UINT16_MAX ||
    stdCdSize === UINT32_MAX ||
    stdCdOffset === UINT32_MAX
  ) {
    return {
      ok: false,
      result: fail('CORRUPT_CENTRAL_DIR', '错误：缺少必需的 ZIP64 目录定位记录，压缩包已损坏'),
    };
  }

  if (diskNumber !== 0 || centralDirDisk !== 0 || diskEntries !== totalEntries) {
    return {
      ok: false,
      result: fail(
        'CORRUPT_CENTRAL_DIR',
        '错误：不支持分卷多盘 ZIP 压缩包，请合并为单个 .zip 文件上传',
      ),
    };
  }

  if (totalEntries === 0) {
    return {
      ok: false,
      result: fail('EMPTY_ARCHIVE', '错误：压缩包为空（0 个文件条目），请放入文件后重新打包上传'),
    };
  }

  if (
    centralDirOffset < LFH_FIXED_SIZE ||
    centralDirSize < CDFH_FIXED_SIZE * totalEntries ||
    centralDirOffset + centralDirSize !== eocdAreaStartOffset
  ) {
    return {
      ok: false,
      result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录偏移或长度越界，压缩包结构不合法'),
    };
  }

  return {
    ok: true,
    info: {
      eocdOffset,
      eocdAreaStartOffset,
      totalEntries,
      centralDirSize,
      centralDirOffset,
    },
  };
}

/**
 * Async wrapper locating EOCD + optional ZIP64 records from `tailBytes` (fetching rare out-of-tail
 * ZIP64 sectors via `readExtraSlice` if needed).
 */
async function parseEocdFromTailAsync(
  tailBytes: Uint8Array,
  tailStartOffset: number,
  totalBytes: number,
  readExtraSlice?: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<{ ok: true; info: ParsedEocdInfo } | { ok: false; result: ZipStructureCheckResult }> {
  const foundLocalPos = findEocdLocalOffset(tailBytes, tailStartOffset, totalBytes);
  if (foundLocalPos < 0) {
    return {
      ok: false,
      result: fail(
        'MISSING_EOCD',
        '错误：未找到合法的 ZIP 尾部结束记录（EOCD），文件可能已截断损坏',
      ),
    };
  }

  const eocdOffset = tailStartOffset + foundLocalPos;
  let locatorBytes: Uint8Array | null = null;
  let z64EocdOffset: number | null = null;
  let z64RecordBytes: Uint8Array | null = null;

  if (eocdOffset >= ZIP64_LOCATOR_SIZE) {
    if (foundLocalPos >= ZIP64_LOCATOR_SIZE) {
      const locPos = foundLocalPos - ZIP64_LOCATOR_SIZE;
      if (readUint32LE(tailBytes, locPos) === SIG_ZIP64_LOCATOR) {
        locatorBytes = tailBytes.subarray(locPos, locPos + ZIP64_LOCATOR_SIZE);
      }
    } else if (readExtraSlice) {
      const fetchedLoc = await readExtraSlice(eocdOffset - ZIP64_LOCATOR_SIZE, ZIP64_LOCATOR_SIZE);
      if (
        fetchedLoc.byteLength === ZIP64_LOCATOR_SIZE &&
        readUint32LE(fetchedLoc, 0) === SIG_ZIP64_LOCATOR
      ) {
        locatorBytes = fetchedLoc;
      }
    }
  }

  if (locatorBytes !== null) {
    z64EocdOffset = readSafeUint64LE(locatorBytes, 8);
    const locatorOffset = eocdOffset - ZIP64_LOCATOR_SIZE;
    if (
      z64EocdOffset !== null &&
      z64EocdOffset >= 0 &&
      z64EocdOffset + ZIP64_EOCD_MIN_SIZE <= locatorOffset
    ) {
      if (z64EocdOffset >= tailStartOffset) {
        const relPos = z64EocdOffset - tailStartOffset;
        if (relPos + ZIP64_EOCD_MIN_SIZE <= tailBytes.byteLength) {
          z64RecordBytes = tailBytes.subarray(relPos, relPos + ZIP64_EOCD_MIN_SIZE);
        }
      } else if (readExtraSlice) {
        const fetchedZ64 = await readExtraSlice(z64EocdOffset, ZIP64_EOCD_MIN_SIZE);
        if (fetchedZ64.byteLength === ZIP64_EOCD_MIN_SIZE) {
          z64RecordBytes = fetchedZ64;
        }
      }
    }
  }

  return resolveAndValidateEocdRecords(
    tailBytes,
    foundLocalPos,
    eocdOffset,
    locatorBytes,
    z64RecordBytes,
    z64EocdOffset,
  );
}

/**
 * Parses all `totalEntries` Central Directory File Headers (CDFH `0x02014b50`),
 * resolving ZIP64 Extended Information Extra Fields (`0x0001`) when present,
 * and returns entries sorted ascending by `localHeaderOffset`.
 */
function parseCentralDirectoryEntries(
  cdBytes: Uint8Array,
  eocd: ParsedEocdInfo,
):
  | { ok: true; sortedEntries: CentralDirEntryInfo[] }
  | { ok: false; result: ZipStructureCheckResult } {
  if (cdBytes.byteLength !== eocd.centralDirSize) {
    return {
      ok: false,
      result: fail('CORRUPT_CENTRAL_DIR', '错误：读取到的 ZIP 中央目录长度不完整'),
    };
  }

  const entries: CentralDirEntryInfo[] = [];
  let cursor = 0;

  for (let i = 0; i < eocd.totalEntries; i++) {
    if (cursor + CDFH_FIXED_SIZE > cdBytes.byteLength) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录记录被截断，压缩包已损坏'),
      };
    }

    if (readUint32LE(cdBytes, cursor) !== SIG_CDFH) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录文件头签名无效，压缩包结构已损坏'),
      };
    }

    const flags = readUint16LE(cdBytes, cursor + 8);
    const compressionMethod = readUint16LE(cdBytes, cursor + 10);
    const crc32 = readUint32LE(cdBytes, cursor + 16);
    const rawCompSize = readUint32LE(cdBytes, cursor + 20);
    const rawUncompSize = readUint32LE(cdBytes, cursor + 24);
    const fileNameLength = readUint16LE(cdBytes, cursor + 28);
    const extraFieldLength = readUint16LE(cdBytes, cursor + 30);
    const fileCommentLength = readUint16LE(cdBytes, cursor + 32);
    const rawDiskStart = readUint16LE(cdBytes, cursor + 34);
    const rawLocalHeaderOffset = readUint32LE(cdBytes, cursor + 42);

    const recordEnd =
      cursor + CDFH_FIXED_SIZE + fileNameLength + extraFieldLength + fileCommentLength;
    if (recordEnd > cdBytes.byteLength) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录文件名或扩展区越界，压缩包已损坏'),
      };
    }

    let compressedSize = rawCompSize;
    let uncompressedSize = rawUncompSize;
    let localHeaderOffset = rawLocalHeaderOffset;
    let diskNumberStart = rawDiskStart;

    const needUncomp64 = rawUncompSize === UINT32_MAX;
    const needComp64 = rawCompSize === UINT32_MAX;
    const needOffset64 = rawLocalHeaderOffset === UINT32_MAX;
    const needDisk64 = rawDiskStart === UINT16_MAX;

    if (needUncomp64 || needComp64 || needOffset64 || needDisk64) {
      const extraStart = cursor + CDFH_FIXED_SIZE + fileNameLength;
      const extraEnd = extraStart + extraFieldLength;
      let extraPos = extraStart;
      let resolvedZip64 = false;

      while (extraPos + 4 <= extraEnd) {
        const headerId = readUint16LE(cdBytes, extraPos);
        const dataSize = readUint16LE(cdBytes, extraPos + 2);
        const fieldDataStart = extraPos + 4;
        const fieldDataEnd = fieldDataStart + dataSize;
        if (fieldDataEnd > extraEnd) {
          return {
            ok: false,
            result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录扩展字段长度越界'),
          };
        }

        if (headerId === 0x0001) {
          const requiredBytes =
            (needUncomp64 ? 8 : 0) +
            (needComp64 ? 8 : 0) +
            (needOffset64 ? 8 : 0) +
            (needDisk64 ? 4 : 0);

          if (dataSize < requiredBytes) {
            return {
              ok: false,
              result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 扩展字段（0x0001）长度不足'),
            };
          }

          let zCursor = fieldDataStart;
          if (needUncomp64) {
            const val = readSafeUint64LE(cdBytes, zCursor);
            if (val === null) {
              return {
                ok: false,
                result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 原始大小超出安全范围'),
              };
            }
            uncompressedSize = val;
            zCursor += 8;
          }
          if (needComp64) {
            const val = readSafeUint64LE(cdBytes, zCursor);
            if (val === null) {
              return {
                ok: false,
                result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 压缩后大小超出安全范围'),
              };
            }
            compressedSize = val;
            zCursor += 8;
          }
          if (needOffset64) {
            const val = readSafeUint64LE(cdBytes, zCursor);
            if (val === null) {
              return {
                ok: false,
                result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 本地文件头偏移超出安全范围'),
              };
            }
            localHeaderOffset = val;
            zCursor += 8;
          }
          if (needDisk64) {
            diskNumberStart = readUint32LE(cdBytes, zCursor);
          }

          resolvedZip64 = true;
          break;
        }

        extraPos = fieldDataEnd;
      }

      if (!resolvedZip64) {
        return {
          ok: false,
          result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP64 条目缺少 0x0001 扩展信息字段'),
        };
      }
    }

    if (diskNumberStart !== 0) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：不支持跨分卷条目 ZIP 压缩包'),
      };
    }

    if (
      localHeaderOffset < 0 ||
      localHeaderOffset + LFH_FIXED_SIZE > eocd.centralDirOffset
    ) {
      return {
        ok: false,
        result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 条目本地文件头偏移超出数据区范围'),
      };
    }

    entries.push({
      flags,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      fileNameLength,
      localHeaderOffset,
    });

    cursor = recordEnd;
  }

  if (cursor !== cdBytes.byteLength) {
    return {
      ok: false,
      result: fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 中央目录存在未对齐冗余字节，结构异常'),
    };
  }

  const sortedEntries = entries.slice().sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  return { ok: true, sortedEntries };
}

/**
 * Verifies full monotonic non-overlapping offset bounds across all sorted CD entries.
 */
function verifySortedEntryOffsetBounds(
  sortedEntries: readonly CentralDirEntryInfo[],
  centralDirOffset: number,
): ZipStructureCheckResult | null {
  if (sortedEntries[0]!.localHeaderOffset !== 0) {
    return fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 首条文件头未从偏移 0 开始，结构异常');
  }

  for (let i = 0; i < sortedEntries.length; i++) {
    const entry = sortedEntries[i]!;
    const nextOffset =
      i + 1 < sortedEntries.length
        ? sortedEntries[i + 1]!.localHeaderOffset
        : centralDirOffset;

    if (entry.localHeaderOffset >= nextOffset) {
      return fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 条目本地文件头偏移存在重复或重叠');
    }

    const hasCdDataDescriptor = (entry.flags & FLAG_DATA_DESCRIPTOR) !== 0;
    const minEntryEndWithoutLfhExtra =
      entry.localHeaderOffset +
      LFH_FIXED_SIZE +
      entry.fileNameLength +
      entry.compressedSize +
      (hasCdDataDescriptor ? 12 : 0);

    if (minEntryEndWithoutLfhExtra > nextOffset) {
      return fail('CORRUPT_CENTRAL_DIR', '错误：ZIP 条目压缩数据范围越界或相互重叠');
    }
  }

  return null;
}

/**
 * Verifies a single Central Directory entry against its actual 30-byte Local File Header (LFH)
 * and the non-overlap boundary `nextOffset`.
 */
function verifyEntryAgainstLfh(
  entry: CentralDirEntryInfo,
  lfh: LfhHeaderSummary | null,
  nextOffset: number,
): ZipStructureCheckResult | null {
  if (!lfh) {
    return fail(
      'LFH_MISMATCH',
      '错误：中央目录指向的偏移处未找到合法的本地文件头（PK\\x03\\x04），压缩包已损坏',
    );
  }

  if (lfh.fileNameLength !== entry.fileNameLength) {
    return fail('LFH_MISMATCH', '错误：ZIP 本地文件头与中央目录的文件名长度不一致');
  }

  if (lfh.compressionMethod !== entry.compressionMethod) {
    return fail('LFH_MISMATCH', '错误：ZIP 本地文件头与中央目录的压缩算法不一致');
  }

  const lfhHasDataDescriptor = (lfh.flags & FLAG_DATA_DESCRIPTOR) !== 0;
  if (!lfhHasDataDescriptor) {
    if (lfh.crc32 !== entry.crc32) {
      return fail('LFH_MISMATCH', '错误：ZIP 本地文件头与中央目录的 CRC32 校验值不一致');
    }
    if (lfh.compressedSize !== UINT32_MAX && lfh.compressedSize !== entry.compressedSize) {
      return fail('LFH_MISMATCH', '错误：ZIP 本地文件头与中央目录的压缩体积不一致');
    }
  }

  const hasAnyDataDescriptor = ((lfh.flags | entry.flags) & FLAG_DATA_DESCRIPTOR) !== 0;
  const minEntryEnd =
    entry.localHeaderOffset +
    LFH_FIXED_SIZE +
    lfh.fileNameLength +
    lfh.extraFieldLength +
    entry.compressedSize +
    (hasAnyDataDescriptor ? 12 : 0);

  if (minEntryEnd > nextOffset) {
    return fail('LFH_MISMATCH', '错误：ZIP 本地文件头及数据区长度越过下一条目边界，压缩包已损坏');
  }

  return null;
}

/**
 * Bounded-memory streaming ZIP structure validator (< 2 MB RAM).
 * Designed for Cloudflare Worker streaming upload (`POST /api/v1/files`) alongside R2 `FixedLengthStream`:
 * - Works across arbitrary chunk boundaries (including 1-byte chunks);
 * - Maintains a 512 KiB circular tail buffer for zero-extra-IO EOCD & Central Directory parsing;
 * - Uses a cross-chunk 30-byte sliding window + SIMD `indexOf(0x50)` interior scan to index up to 65,536 `PK\x03\x04` LFH headers on the fly.
 */
export class StreamingZipValidator {
  private readonly expectedSize: number;
  private readonly maxBytes: number;

  private totalBytes = 0;

  private readonly headBuf = new Uint8Array(STREAM_HEAD_CAPTURE_BYTES);
  private headLen = 0;

  private readonly tailRing = new Uint8Array(STREAM_TAIL_RING_BYTES);
  private tailWritePos = 0;
  private tailStoredBytes = 0;

  // Cross-chunk sliding window (at most 29 carryover bytes needed to detect any 30-byte LFH crossing chunk borders)
  private readonly carryBuf = new Uint8Array(64);
  private readonly boundaryScratch = new Uint8Array(64);
  private carryLen = 0;
  private carryStartOffset = 0;

  private readonly lfhMap = new Map<number, LfhHeaderSummary>();

  constructor(expectedSize: number, maxBytes: number = ZIP_MAX_SINGLE_FILE_BYTES) {
    this.expectedSize = expectedSize;
    this.maxBytes = maxBytes;
  }

  private recordLfhAtView(absOffset: number, buf: Uint8Array, viewPos: number): void {
    if (this.lfhMap.size >= MAX_RECORDED_LFH_CANDIDATES) {
      return;
    }
    const summary = parseLfhSummaryAt(buf, viewPos);
    if (summary) {
      this.lfhMap.set(absOffset, summary);
    }
  }

  pushChunk(chunk: Uint8Array): void {
    const len = chunk.byteLength;
    if (len === 0) return;

    const chunkAbsStart = this.totalBytes;
    this.totalBytes += len;

    // 1. Capture leading 64 bytes for immediate offset-0 signature diagnosis
    if (this.headLen < STREAM_HEAD_CAPTURE_BYTES) {
      const copyCount = Math.min(STREAM_HEAD_CAPTURE_BYTES - this.headLen, len);
      this.headBuf.set(chunk.subarray(0, copyCount), this.headLen);
      this.headLen += copyCount;
    }

    // Stop indexing if file already exceeds hard byte limit to guarantee O(1) memory on oversized streams
    if (this.totalBytes > this.maxBytes || this.expectedSize > this.maxBytes) {
      return;
    }

    // 2. Cross-chunk 30-byte LFH sliding scanner (visits every start offset 0..N-30 exactly once)
    if (len < LFH_FIXED_SIZE) {
      if (this.carryLen === 0) {
        this.carryStartOffset = chunkAbsStart;
      }
      this.carryBuf.set(chunk, this.carryLen);
      this.carryLen += len;

      if (this.carryLen >= LFH_FIXED_SIZE) {
        const maxStart = this.carryLen - LFH_FIXED_SIZE;
        for (let s = 0; s <= maxStart; s++) {
          if (
            this.carryBuf[s] === 0x50 &&
            this.carryBuf[s + 1] === 0x4b &&
            this.carryBuf[s + 2] === 0x03 &&
            this.carryBuf[s + 3] === 0x04
          ) {
            this.recordLfhAtView(this.carryStartOffset + s, this.carryBuf, s);
          }
        }
        const keep = LFH_FIXED_SIZE - 1; // 29 bytes
        const consumed = this.carryLen - keep;
        this.carryBuf.copyWithin(0, consumed, this.carryLen);
        this.carryStartOffset += consumed;
        this.carryLen = keep;
      }
    } else {
      // len >= 30: first resolve any 30-byte LFH that started inside the <= 29 carryover bytes
      if (this.carryLen > 0) {
        const neededFromChunk = LFH_FIXED_SIZE - 1; // 29 bytes ensures carry[carryLen-1] has 30 bytes available
        this.boundaryScratch.set(this.carryBuf.subarray(0, this.carryLen), 0);
        this.boundaryScratch.set(chunk.subarray(0, neededFromChunk), this.carryLen);

        for (let s = 0; s < this.carryLen; s++) {
          if (
            this.boundaryScratch[s] === 0x50 &&
            this.boundaryScratch[s + 1] === 0x4b &&
            this.boundaryScratch[s + 2] === 0x03 &&
            this.boundaryScratch[s + 3] === 0x04
          ) {
            this.recordLfhAtView(this.carryStartOffset + s, this.boundaryScratch, s);
          }
        }
      }

      // Fast SIMD indexOf(0x50) scan across the entire interior of `chunk`
      const interiorLimit = len - LFH_FIXED_SIZE;
      let pos = 0;
      while (pos <= interiorLimit) {
        const hit = chunk.indexOf(0x50, pos);
        if (hit === -1 || hit > interiorLimit) {
          break;
        }
        if (chunk[hit + 1] === 0x4b && chunk[hit + 2] === 0x03 && chunk[hit + 3] === 0x04) {
          this.recordLfhAtView(chunkAbsStart + hit, chunk, hit);
        }
        pos = hit + 1;
      }

      // Retain trailing 29 bytes as carryover for next chunk
      const keep = LFH_FIXED_SIZE - 1;
      this.carryBuf.set(chunk.subarray(len - keep), 0);
      this.carryStartOffset = chunkAbsStart + len - keep;
      this.carryLen = keep;
    }

    // 3. Update bounded 512 KiB circular tail buffer via bulk TypedArray memcpy
    if (len >= STREAM_TAIL_RING_BYTES) {
      this.tailRing.set(chunk.subarray(len - STREAM_TAIL_RING_BYTES), 0);
      this.tailWritePos = 0;
      this.tailStoredBytes = STREAM_TAIL_RING_BYTES;
    } else {
      const firstCopy = Math.min(len, STREAM_TAIL_RING_BYTES - this.tailWritePos);
      this.tailRing.set(chunk.subarray(0, firstCopy), this.tailWritePos);
      if (firstCopy < len) {
        this.tailRing.set(chunk.subarray(firstCopy), 0);
      }
      this.tailWritePos = (this.tailWritePos + len) % STREAM_TAIL_RING_BYTES;
      this.tailStoredBytes = Math.min(STREAM_TAIL_RING_BYTES, this.tailStoredBytes + len);
    }
  }

  private extractLinearTail(): Uint8Array {
    if (this.tailStoredBytes === 0) {
      return new Uint8Array(0);
    }
    if (this.tailStoredBytes < STREAM_TAIL_RING_BYTES) {
      return this.tailRing.subarray(0, this.tailStoredBytes);
    }
    if (this.tailWritePos === 0) {
      return this.tailRing.subarray(0, STREAM_TAIL_RING_BYTES);
    }
    const linear = new Uint8Array(STREAM_TAIL_RING_BYTES);
    const firstPartLen = STREAM_TAIL_RING_BYTES - this.tailWritePos;
    linear.set(this.tailRing.subarray(this.tailWritePos), 0);
    linear.set(this.tailRing.subarray(0, this.tailWritePos), firstPartLen);
    return linear;
  }

  async finalize(
    readRange?: (offset: number, length: number) => Promise<Uint8Array>,
  ): Promise<ZipStructureCheckResult> {
    if (this.expectedSize <= 0 && this.totalBytes === 0) {
      return fail('EMPTY_FILE', '错误：文件为空（0 字节），请上传有效的 .zip 压缩包');
    }
    if (this.expectedSize > this.maxBytes || this.totalBytes > this.maxBytes) {
      return fail(
        'FILE_TOO_LARGE',
        `错误：单个 ZIP 压缩包不能超过 ${formatByteLimit(this.maxBytes)}，请精简或压缩后上传`,
      );
    }
    if (this.totalBytes === 0) {
      return fail('EMPTY_FILE', '错误：未接收到任何文件数据（0 字节），请重新上传');
    }

    const headView = this.headBuf.subarray(0, this.headLen);
    const headErr = checkInitialHeaderSignature(headView);
    if (headErr) {
      return headErr;
    }

    if (this.totalBytes !== this.expectedSize) {
      return fail('MISSING_EOCD', '错误：上传字节流长度与声明大小不一致，压缩包未完整传输');
    }

    const tailBytes = this.extractLinearTail();
    const tailStartOffset = this.totalBytes - tailBytes.byteLength;

    const eocdOutcome = await parseEocdFromTailAsync(
      tailBytes,
      tailStartOffset,
      this.totalBytes,
      readRange,
    );
    if (!eocdOutcome.ok) {
      return eocdOutcome.result;
    }

    const eocd = eocdOutcome.info;
    let cdBytes: Uint8Array;

    if (eocd.centralDirOffset >= tailStartOffset) {
      const cdRelStart = eocd.centralDirOffset - tailStartOffset;
      cdBytes = tailBytes.subarray(cdRelStart, cdRelStart + eocd.centralDirSize);
    } else {
      if (eocd.centralDirSize > MAX_EXTERNAL_CENTRAL_DIR_BYTES || !readRange) {
        return fail(
          'CORRUPT_CENTRAL_DIR',
          '错误：压缩包中央目录超出校验上限，请合并零散小文件后重新打包上传',
        );
      }
      cdBytes = await readRange(eocd.centralDirOffset, eocd.centralDirSize);
    }

    const cdOutcome = parseCentralDirectoryEntries(cdBytes, eocd);
    if (!cdOutcome.ok) {
      return cdOutcome.result;
    }

    const { sortedEntries } = cdOutcome;

    // 1. Verify each entry's LFH signature & metadata consistency first so tampered offsets report LFH_MISMATCH
    for (let i = 0; i < sortedEntries.length; i++) {
      const entry = sortedEntries[i]!;
      const nextOffset =
        i + 1 < sortedEntries.length
          ? sortedEntries[i + 1]!.localHeaderOffset
          : eocd.centralDirOffset;

      let lfh = this.lfhMap.get(entry.localHeaderOffset) ?? null;

      if (!lfh && entry.localHeaderOffset >= tailStartOffset) {
        lfh = parseLfhSummaryAt(tailBytes, entry.localHeaderOffset - tailStartOffset);
      }
      if (!lfh && readRange && this.lfhMap.size >= MAX_RECORDED_LFH_CANDIDATES) {
        const rawLfh = await readRange(entry.localHeaderOffset, LFH_FIXED_SIZE);
        lfh = parseLfhSummaryAt(rawLfh, 0);
      }

      const lfhErr = verifyEntryAgainstLfh(entry, lfh, nextOffset);
      if (lfhErr) {
        return lfhErr;
      }
    }

    // 2. Verify offset-0 start and monotonic non-overlapping bounds across all entries
    const boundsErr = verifySortedEntryOffsetBounds(sortedEntries, eocd.centralDirOffset);
    if (boundsErr) {
      return boundsErr;
    }

    return {
      valid: true,
      entryCount: eocd.totalEntries,
    };
  }
}

/**
 * Synchronous in-memory ZIP container structure validator.
 */
export function validateZipBytes(
  bytes: Uint8Array,
  fileName?: string,
  maxBytes: number = ZIP_MAX_SINGLE_FILE_BYTES,
): ZipStructureCheckResult {
  if (fileName !== undefined && !hasValidZipExtension(fileName)) {
    return fail('INVALID_EXTENSION', '错误：仅支持上传扩展名为 .zip 的压缩包文件');
  }

  const totalBytes = bytes.byteLength;
  if (totalBytes === 0) {
    return fail('EMPTY_FILE', '错误：压缩包文件为空（0 字节），请重新选择文件');
  }
  if (totalBytes > maxBytes) {
    return fail(
      'FILE_TOO_LARGE',
      `错误：单个 ZIP 压缩包不能超过 ${formatByteLimit(maxBytes)}，请压缩后重新上传`,
    );
  }

  const headErr = checkInitialHeaderSignature(bytes.subarray(0, Math.min(totalBytes, 64)));
  if (headErr) {
    return headErr;
  }

  const foundPos = findEocdLocalOffset(bytes, 0, totalBytes);
  if (foundPos < 0) {
    return fail(
      'MISSING_EOCD',
      '错误：未找到合法的 ZIP 尾部结束记录（EOCD），文件可能已截断损坏',
    );
  }

  const eocdOffset = foundPos;
  let locatorBytes: Uint8Array | null = null;
  let z64EocdOffset: number | null = null;
  let z64RecordBytes: Uint8Array | null = null;

  if (
    eocdOffset >= ZIP64_LOCATOR_SIZE &&
    readUint32LE(bytes, eocdOffset - ZIP64_LOCATOR_SIZE) === SIG_ZIP64_LOCATOR
  ) {
    const locatorOffset = eocdOffset - ZIP64_LOCATOR_SIZE;
    locatorBytes = bytes.subarray(locatorOffset, locatorOffset + ZIP64_LOCATOR_SIZE);
    z64EocdOffset = readSafeUint64LE(locatorBytes, 8);
    if (
      z64EocdOffset !== null &&
      z64EocdOffset >= 0 &&
      z64EocdOffset + ZIP64_EOCD_MIN_SIZE <= locatorOffset
    ) {
      z64RecordBytes = bytes.subarray(z64EocdOffset, z64EocdOffset + ZIP64_EOCD_MIN_SIZE);
    }
  }

  const eocdOutcome = resolveAndValidateEocdRecords(
    bytes,
    foundPos,
    eocdOffset,
    locatorBytes,
    z64RecordBytes,
    z64EocdOffset,
  );
  if (!eocdOutcome.ok) {
    return eocdOutcome.result;
  }

  const eocd = eocdOutcome.info;
  const cdBytes = bytes.subarray(eocd.centralDirOffset, eocd.centralDirOffset + eocd.centralDirSize);
  const cdOutcome = parseCentralDirectoryEntries(cdBytes, eocd);
  if (!cdOutcome.ok) {
    return cdOutcome.result;
  }

  const { sortedEntries } = cdOutcome;

  for (let i = 0; i < sortedEntries.length; i++) {
    const entry = sortedEntries[i]!;
    const nextOffset =
      i + 1 < sortedEntries.length
        ? sortedEntries[i + 1]!.localHeaderOffset
        : eocd.centralDirOffset;

    const lfh = parseLfhSummaryAt(bytes, entry.localHeaderOffset);
    const lfhErr = verifyEntryAgainstLfh(entry, lfh, nextOffset);
    if (lfhErr) {
      return lfhErr;
    }
  }

  const boundsErr = verifySortedEntryOffsetBounds(sortedEntries, eocd.centralDirOffset);
  if (boundsErr) {
    return boundsErr;
  }

  return {
    valid: true,
    entryCount: eocd.totalEntries,
  };
}

async function readBoundedBlobSlice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  const slice = blob.slice(start, end);
  const buffer = await slice.arrayBuffer();
  return new Uint8Array(buffer);
}

function buildSampledEntryIndices(totalCount: number): number[] {
  if (totalCount <= BLOB_FULL_LFH_CHECK_THRESHOLD) {
    const all: number[] = [];
    for (let i = 0; i < totalCount; i++) {
      all.push(i);
    }
    return all;
  }

  const headCount = 64;
  const tailCount = 64;
  const middleSamples = BLOB_FULL_LFH_CHECK_THRESHOLD - headCount - tailCount; // 384
  const selected = new Set<number>();

  for (let i = 0; i < headCount; i++) {
    selected.add(i);
  }
  const middleSpan = totalCount - headCount - tailCount;
  for (let m = 0; m < middleSamples; m++) {
    const idx = headCount + Math.floor(((m + 0.5) * middleSpan) / middleSamples);
    selected.add(idx);
  }
  for (let i = totalCount - tailCount; i < totalCount; i++) {
    selected.add(i);
  }

  return Array.from(selected).sort((a, b) => a - b);
}

/**
 * Browser-friendly bounded-memory (< 2 MB peak) ZIP container structure validator using `Blob.slice()`.
 * NEVER calls `blob.arrayBuffer()` on the full `Blob`:
 * - Slices leading 64 bytes for header verification;
 * - Slices trailing `min(blob.size, 589824)` bytes for EOCD, ZIP64, and Central Directory parsing;
 * - Slices 30-byte LFHs on demand (all entries when `<= 512`, or head/tail + uniform 512-entry sample when `> 512`)
 *   and verifies monotonic non-overlapping bounds across ALL entries.
 */
export async function validateZipBlob(
  blob: Blob,
  fileName: string,
  maxBytes: number = ZIP_MAX_SINGLE_FILE_BYTES,
): Promise<ZipStructureCheckResult> {
  if (!hasValidZipExtension(fileName)) {
    return fail('INVALID_EXTENSION', '错误：仅支持上传扩展名为 .zip 的压缩包文件');
  }

  const totalBytes = blob.size;
  if (totalBytes === 0) {
    return fail('EMPTY_FILE', '错误：所选压缩包文件为空（0 字节），请重新打包上传');
  }
  if (totalBytes > maxBytes) {
    return fail(
      'FILE_TOO_LARGE',
      `错误：单个 ZIP 压缩包不能超过 ${formatByteLimit(maxBytes)}，请精简或压缩后重新上传`,
    );
  }

  const headEnd = Math.min(totalBytes, BLOB_HEAD_SLICE_BYTES);
  const headBytes = await readBoundedBlobSlice(blob, 0, headEnd);
  const headErr = checkInitialHeaderSignature(headBytes);
  if (headErr) {
    return headErr;
  }

  const tailLen = Math.min(totalBytes, BLOB_TAIL_SLICE_BYTES);
  const tailStartOffset = totalBytes - tailLen;
  const tailBytes = await readBoundedBlobSlice(blob, tailStartOffset, totalBytes);

  const eocdOutcome = await parseEocdFromTailAsync(
    tailBytes,
    tailStartOffset,
    totalBytes,
    (offset, length) => readBoundedBlobSlice(blob, offset, Math.min(totalBytes, offset + length)),
  );
  if (!eocdOutcome.ok) {
    return eocdOutcome.result;
  }

  const eocd = eocdOutcome.info;
  let cdBytes: Uint8Array;

  if (eocd.centralDirOffset >= tailStartOffset) {
    const relStart = eocd.centralDirOffset - tailStartOffset;
    cdBytes = tailBytes.subarray(relStart, relStart + eocd.centralDirSize);
  } else {
    if (eocd.centralDirSize > MAX_EXTERNAL_CENTRAL_DIR_BYTES) {
      return fail(
        'CORRUPT_CENTRAL_DIR',
        '错误：压缩包中央目录超出校验上限，请合并零散小文件后重新打包上传',
      );
    }
    cdBytes = await readBoundedBlobSlice(
      blob,
      eocd.centralDirOffset,
      eocd.centralDirOffset + eocd.centralDirSize,
    );
  }

  const cdOutcome = parseCentralDirectoryEntries(cdBytes, eocd);
  if (!cdOutcome.ok) {
    return cdOutcome.result;
  }

  const { sortedEntries } = cdOutcome;
  const indicesToInspect = buildSampledEntryIndices(sortedEntries.length);

  for (const idx of indicesToInspect) {
    const entry = sortedEntries[idx]!;
    const nextOffset =
      idx + 1 < sortedEntries.length
        ? sortedEntries[idx + 1]!.localHeaderOffset
        : eocd.centralDirOffset;

    let lfh: LfhHeaderSummary | null = null;
    if (entry.localHeaderOffset + LFH_FIXED_SIZE <= headBytes.byteLength) {
      lfh = parseLfhSummaryAt(headBytes, entry.localHeaderOffset);
    } else if (
      entry.localHeaderOffset >= tailStartOffset &&
      entry.localHeaderOffset + LFH_FIXED_SIZE <= totalBytes
    ) {
      lfh = parseLfhSummaryAt(tailBytes, entry.localHeaderOffset - tailStartOffset);
    } else {
      const lfhSlice = await readBoundedBlobSlice(
        blob,
        entry.localHeaderOffset,
        entry.localHeaderOffset + LFH_FIXED_SIZE,
      );
      lfh = parseLfhSummaryAt(lfhSlice, 0);
    }

    const lfhErr = verifyEntryAgainstLfh(entry, lfh, nextOffset);
    if (lfhErr) {
      return lfhErr;
    }
  }

  const boundsErr = verifySortedEntryOffsetBounds(sortedEntries, eocd.centralDirOffset);
  if (boundsErr) {
    return boundsErr;
  }

  return {
    valid: true,
    entryCount: eocd.totalEntries,
  };
}
