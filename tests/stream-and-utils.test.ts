import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildR2ObjectKey,
  decodeAndSanitizeFileName,
  generateReceipt,
  sha256Hex,
  validateAndSanitizeZipFileName,
} from '../worker/src/utils/receipt';
import {
  MAX_UPLOAD_BYTES,
  UploadValidationError,
  streamValidatedUploadToR2,
} from '../worker/src/utils/stream-upload';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, chunk: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.byteLength; i++) {
    c = (CRC32_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createChunkedStream(
  data: Uint8Array,
  chunkSize: number,
  hooks?: { onCancel?: () => void; closeEarlyAtBytes?: number; appendExtraBytes?: Uint8Array },
): ReadableStream<Uint8Array> {
  let offset = 0;
  let extraSent = false;
  const effectiveEnd =
    hooks?.closeEarlyAtBytes !== undefined
      ? Math.min(data.byteLength, hooks.closeEarlyAtBytes)
      : data.byteLength;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset < effectiveEnd) {
        const nextEnd = Math.min(offset + chunkSize, effectiveEnd);
        controller.enqueue(data.slice(offset, nextEnd));
        offset = nextEnd;
        return;
      }
      if (!extraSent && hooks?.appendExtraBytes && hooks.appendExtraBytes.byteLength > 0) {
        extraSent = true;
        controller.enqueue(hooks.appendExtraBytes);
        return;
      }
      controller.close();
    },
    cancel() {
      hooks?.onCancel?.();
    },
  });
}

/**
 * Generates an exact `totalArchiveBytes` valid single-entry STORED ZIP stream on the fly
 * using a shared 64 KiB zero chunk (allocates < 100 KiB total even for 50,000,000 bytes).
 */
function createExactSizeStreamingZip(totalArchiveBytes: number): ReadableStream<Uint8Array> {
  const fileNameBytes = new TextEncoder().encode('payload.bin'); // 11 bytes
  const lfhSize = 30 + fileNameBytes.byteLength; // 41 bytes
  const cdhSize = 46 + fileNameBytes.byteLength; // 57 bytes
  const eocdSize = 22;
  const overhead = lfhSize + cdhSize + eocdSize; // 120 bytes
  if (totalArchiveBytes < overhead) {
    throw new RangeError(`totalArchiveBytes (${totalArchiveBytes}) must be >= ${overhead}`);
  }

  const payloadLength = totalArchiveBytes - overhead;
  const sharedZeroBlock = new Uint8Array(65_536);

  let crc = 0;
  let remForCrc = payloadLength;
  while (remForCrc > 0) {
    const step = Math.min(remForCrc, sharedZeroBlock.byteLength);
    crc = updateCrc32(
      crc,
      step === sharedZeroBlock.byteLength
        ? sharedZeroBlock
        : sharedZeroBlock.subarray(0, step),
    );
    remForCrc -= step;
  }

  const lfh = new Uint8Array(lfhSize);
  const lfhView = new DataView(lfh.buffer);
  lfhView.setUint32(0, 0x04034b50, true);
  lfhView.setUint16(4, 20, true);
  lfhView.setUint16(6, 0, true);
  lfhView.setUint16(8, 0, true);
  lfhView.setUint16(10, 0, true);
  lfhView.setUint16(12, 0x5991, true);
  lfhView.setUint32(14, crc, true);
  lfhView.setUint32(18, payloadLength, true);
  lfhView.setUint32(22, payloadLength, true);
  lfhView.setUint16(26, fileNameBytes.byteLength, true);
  lfhView.setUint16(28, 0, true);
  lfh.set(fileNameBytes, 30);

  const trailer = new Uint8Array(cdhSize + eocdSize);
  const trailerView = new DataView(trailer.buffer);
  trailerView.setUint32(0, 0x02014b50, true);
  trailerView.setUint16(4, 20, true);
  trailerView.setUint16(6, 20, true);
  trailerView.setUint16(8, 0, true);
  trailerView.setUint16(10, 0, true);
  trailerView.setUint16(12, 0, true);
  trailerView.setUint16(14, 0x5991, true);
  trailerView.setUint32(16, crc, true);
  trailerView.setUint32(20, payloadLength, true);
  trailerView.setUint32(24, payloadLength, true);
  trailerView.setUint16(28, fileNameBytes.byteLength, true);
  trailerView.setUint16(30, 0, true);
  trailerView.setUint16(32, 0, true);
  trailerView.setUint16(34, 0, true);
  trailerView.setUint16(36, 0, true);
  trailerView.setUint32(38, 0, true);
  trailerView.setUint32(42, 0, true);
  trailer.set(fileNameBytes, 46);

  const cdOffset = lfhSize + payloadLength;
  const eocdOffset = cdhSize;
  trailerView.setUint32(eocdOffset + 0, 0x06054b50, true);
  trailerView.setUint16(eocdOffset + 4, 0, true);
  trailerView.setUint16(eocdOffset + 6, 0, true);
  trailerView.setUint16(eocdOffset + 8, 1, true);
  trailerView.setUint16(eocdOffset + 10, 1, true);
  trailerView.setUint32(eocdOffset + 12, cdhSize, true);
  trailerView.setUint32(eocdOffset + 16, cdOffset, true);
  trailerView.setUint16(eocdOffset + 20, 0, true);

  let phase: 'lfh' | 'payload' | 'trailer' | 'done' = 'lfh';
  let remainingPayload = payloadLength;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (phase === 'lfh') {
        phase = 'payload';
        controller.enqueue(lfh);
        return;
      }
      if (phase === 'payload') {
        if (remainingPayload > 0) {
          const n = Math.min(remainingPayload, sharedZeroBlock.byteLength);
          remainingPayload -= n;
          controller.enqueue(
            n === sharedZeroBlock.byteLength
              ? sharedZeroBlock
              : sharedZeroBlock.subarray(0, n),
          );
          return;
        }
        phase = 'trailer';
      }
      if (phase === 'trailer') {
        phase = 'done';
        controller.enqueue(trailer);
        controller.close();
      }
    },
  });
}

function appendZipComment(zipBytes: Uint8Array, commentText: string): Uint8Array {
  const commentBytes = new TextEncoder().encode(commentText);
  const out = new Uint8Array(zipBytes.byteLength + commentBytes.byteLength);
  out.set(zipBytes, 0);
  out.set(commentBytes, zipBytes.byteLength);
  const eocdPos = zipBytes.byteLength - 22;
  const dv = new DataView(out.buffer);
  dv.setUint16(eocdPos + 20, commentBytes.byteLength, true);
  return out;
}

function buildStreamingFflateZip(): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, data) => {
    if (err) throw err;
    chunks.push(data.slice());
  });

  const passEntry = new ZipPassThrough('raw/firmware.exe');
  zip.add(passEntry);
  passEntry.push(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), true);

  const deflateEntry = new ZipDeflate('docs/report.pdf', { level: 6 });
  zip.add(deflateEntry);
  deflateEntry.push(new TextEncoder().encode('%PDF-1.7\nstream-deflate-payload\n%%EOF'), true);

  zip.end();

  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function buildZip64SingleEntryZip(fileName: string, payload: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(fileName);
  const crc = updateCrc32(0, payload);
  const lfhLen = 30 + nameBytes.byteLength;
  const z64ExtraLen = 28;
  const cdhLen = 46 + nameBytes.byteLength + z64ExtraLen;
  const z64EocdLen = 56;
  const z64LocLen = 20;
  const eocdLen = 22;

  const totalLen = lfhLen + payload.byteLength + cdhLen + z64EocdLen + z64LocLen + eocdLen;
  const buf = new Uint8Array(totalLen);
  const dv = new DataView(buf.buffer);

  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 45, true);
  dv.setUint16(6, 0x0001, true); // encryption flag bit set — must be permitted!
  dv.setUint16(8, 0, true);
  dv.setUint32(14, crc, true);
  dv.setUint32(18, payload.byteLength, true);
  dv.setUint32(22, payload.byteLength, true);
  dv.setUint16(26, nameBytes.byteLength, true);
  dv.setUint16(28, 0, true);
  buf.set(nameBytes, 30);
  buf.set(payload, lfhLen);

  const cdOffset = lfhLen + payload.byteLength;
  dv.setUint32(cdOffset + 0, 0x02014b50, true);
  dv.setUint16(cdOffset + 4, 45, true);
  dv.setUint16(cdOffset + 6, 45, true);
  dv.setUint16(cdOffset + 8, 0x0001, true); // encryption flag bit set
  dv.setUint16(cdOffset + 10, 0, true);
  dv.setUint32(cdOffset + 16, crc, true);
  dv.setUint32(cdOffset + 20, 0xffffffff, true);
  dv.setUint32(cdOffset + 24, 0xffffffff, true);
  dv.setUint16(cdOffset + 28, nameBytes.byteLength, true);
  dv.setUint16(cdOffset + 30, z64ExtraLen, true);
  dv.setUint16(cdOffset + 32, 0, true);
  dv.setUint16(cdOffset + 34, 0, true);
  dv.setUint32(cdOffset + 42, 0xffffffff, true);
  buf.set(nameBytes, cdOffset + 46);

  const extraPos = cdOffset + 46 + nameBytes.byteLength;
  dv.setUint16(extraPos + 0, 0x0001, true);
  dv.setUint16(extraPos + 2, 24, true);
  dv.setUint32(extraPos + 4, payload.byteLength, true);
  dv.setUint32(extraPos + 8, 0, true);
  dv.setUint32(extraPos + 12, payload.byteLength, true);
  dv.setUint32(extraPos + 16, 0, true);
  dv.setUint32(extraPos + 20, 0, true);
  dv.setUint32(extraPos + 24, 0, true);

  const z64EocdOffset = cdOffset + cdhLen;
  dv.setUint32(z64EocdOffset + 0, 0x06064b50, true);
  dv.setUint32(z64EocdOffset + 4, 44, true);
  dv.setUint32(z64EocdOffset + 8, 0, true);
  dv.setUint16(z64EocdOffset + 12, 45, true);
  dv.setUint16(z64EocdOffset + 14, 45, true);
  dv.setUint32(z64EocdOffset + 16, 0, true);
  dv.setUint32(z64EocdOffset + 20, 0, true);
  dv.setUint32(z64EocdOffset + 24, 1, true);
  dv.setUint32(z64EocdOffset + 28, 0, true);
  dv.setUint32(z64EocdOffset + 32, 1, true);
  dv.setUint32(z64EocdOffset + 36, 0, true);
  dv.setUint32(z64EocdOffset + 40, cdhLen, true);
  dv.setUint32(z64EocdOffset + 44, 0, true);
  dv.setUint32(z64EocdOffset + 48, cdOffset, true);
  dv.setUint32(z64EocdOffset + 52, 0, true);

  const z64LocOffset = z64EocdOffset + z64EocdLen;
  dv.setUint32(z64LocOffset + 0, 0x07064b50, true);
  dv.setUint32(z64LocOffset + 4, 0, true);
  dv.setUint32(z64LocOffset + 8, z64EocdOffset, true);
  dv.setUint32(z64LocOffset + 12, 0, true);
  dv.setUint32(z64LocOffset + 16, 1, true);

  const eocdOffset = z64LocOffset + z64LocLen;
  dv.setUint32(eocdOffset + 0, 0x06054b50, true);
  dv.setUint16(eocdOffset + 4, 0, true);
  dv.setUint16(eocdOffset + 6, 0, true);
  dv.setUint16(eocdOffset + 8, 0xffff, true);
  dv.setUint16(eocdOffset + 10, 0xffff, true);
  dv.setUint32(eocdOffset + 12, 0xffffffff, true);
  dv.setUint32(eocdOffset + 16, 0xffffffff, true);
  dv.setUint16(eocdOffset + 20, 0, true);

  return buf;
}

async function drainStreamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value.slice());
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function createMockR2Bucket(options?: { ignoreGetRange?: boolean }) {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const deleteSpy = vi.fn(async (key: string | string[]) => {
    const keys = Array.isArray(key) ? key : [key];
    for (const k of keys) objects.delete(k);
  });
  const put = vi.fn(
    async (key: string, value: ReadableStream<Uint8Array>, putOptions?: unknown) => {
      const bytes = await drainStreamToBytes(value);
      const contentType = (putOptions as { httpMetadata?: { contentType?: string } } | undefined)
        ?.httpMetadata?.contentType;
      objects.set(key, { bytes, contentType });
      return { key, size: bytes.byteLength };
    },
  );
  const get = vi.fn(
    async (key: string, getOptions?: { range?: { offset: number; length: number } }) => {
      const stored = objects.get(key);
      if (!stored) return null;
      const slice =
        !options?.ignoreGetRange && getOptions?.range
          ? stored.bytes.slice(
              getOptions.range.offset,
              getOptions.range.offset + getOptions.range.length,
            )
          : stored.bytes.slice();
      return {
        key,
        size: slice.byteLength,
        body: createChunkedStream(slice, 16_384),
        bytes: async () => slice,
        arrayBuffer: async () => slice.buffer,
      };
    },
  );
  return { objects, put, get, delete: deleteSpy };
}

describe('Batch 1-D: 10 MB Real ZIP Streaming Uploader & Filename Sanitization (stream-upload.ts & receipt.ts)', () => {
  let unhandledRejections: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandledRejections.push(reason);

  beforeEach(() => {
    unhandledRejections = [];
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 15));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandledRejections).toEqual([]);
  });

  it('accepts valid Deflate ZIPs with mixed inner files (.exe/.pdf/.jpg), comments, uppercase .ZIP, encrypted bit, ZIP64, and 1-byte chunks', async () => {
    expect(MAX_UPLOAD_BYTES).toBe(10_000_000);
    const bucket = createMockR2Bucket();

    // 1. fflate Deflate ZIP with .exe, .pdf, .jpg, directory entry, and archive comment
    const baseZip = zipSync({
      '申报资料/': new Uint8Array(0),
      '申报资料/驱动安装程序.exe': new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 1, 2, 3, 4]),
      '申报资料/医疗器械注册证.pdf': new TextEncoder().encode('%PDF-1.7\ncertificate-body\n%%EOF'),
      '申报资料/设备外观照.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 10, 20, 30, 40]),
    });
    const commentedZip = appendZipComment(baseZip, 'ITEIForm v2.1 医疗装备征集压缩包注释');

    const res1 = await streamValidatedUploadToR2({
      body: createChunkedStream(commentedZip, 1), // 1-byte chunks across every header boundary!
      contentLengthHeader: String(commentedZip.byteLength),
      fileName: '企业申报材料包.ZIP',
      bucket,
      r2Key: 'uploads/2026-12/mixed-1byte.zip',
    });

    expect(res1).toEqual({
      r2Key: 'uploads/2026-12/mixed-1byte.zip',
      mimeType: 'application/zip',
      extension: 'zip',
      sizeBytes: commentedZip.byteLength,
      entryCount: 4,
    });
    expect(bucket.objects.get('uploads/2026-12/mixed-1byte.zip')?.bytes).toEqual(commentedZip);
    expect(bucket.objects.get('uploads/2026-12/mixed-1byte.zip')?.contentType).toBe(
      'application/zip',
    );

    // 2. Streaming fflate ZipPassThrough + ZipDeflate (Data Descriptor bit 3 = 0x0008, LFH crc32/compSize = 0)
    const ddZip = buildStreamingFflateZip();
    const res2 = await streamValidatedUploadToR2({
      body: createChunkedStream(ddZip, 7),
      contentLengthHeader: String(ddZip.byteLength),
      rawFileNameHeader: encodeURIComponent('流式打包附件.Zip'),
      bucket,
      buildR2Key: (ext) => `uploads/2026-12/dd-stream.${ext}`,
    });

    expect(res2).toEqual({
      r2Key: 'uploads/2026-12/dd-stream.zip',
      mimeType: 'application/zip',
      extension: 'zip',
      sizeBytes: ddZip.byteLength,
      entryCount: 2,
    });

    // 3. ZIP64 single-entry archive with encryption bit 0x0001 set
    const z64Zip = buildZip64SingleEntryZip(
      'encrypted-zip64-entry.docx',
      new TextEncoder().encode('zip64-encrypted-payload-content'),
    );
    const res3 = await streamValidatedUploadToR2({
      body: createChunkedStream(z64Zip, 13),
      contentLengthHeader: String(z64Zip.byteLength),
      bucket,
      r2Key: 'uploads/2026-12/archive-z64.zip',
    });
    expect(res3.entryCount).toBe(1);
    expect(res3.mimeType).toBe('application/zip');
  });

  it('verifies large Central Directory (> 512 KB) via R2 range fallback (both native range and full-stream fallback)', async () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 8_000; i++) {
      files[`batch_items/device_record_${String(i).padStart(5, '0')}.txt`] = new Uint8Array([
        65 + (i % 26),
      ]);
    }
    const largeCdZip = zipSync(files, { level: 0 });
    expect(largeCdZip.byteLength).toBeGreaterThan(524_288);

    // A) R2 bucket honoring `{ range: { offset, length } }`
    const rangeBucket = createMockR2Bucket({ ignoreGetRange: false });
    const resRange = await streamValidatedUploadToR2({
      body: createChunkedStream(largeCdZip, 32_768),
      contentLengthHeader: String(largeCdZip.byteLength),
      bucket: rangeBucket,
      r2Key: 'uploads/2026-12/large-cd-range.zip',
    });
    expect(resRange.entryCount).toBe(8_000);
    expect(rangeBucket.get).toHaveBeenCalledTimes(1);

    // B) Mock R2 bucket whose `get(key)` ignores `range` and returns full stream
    const fullGetBucket = createMockR2Bucket({ ignoreGetRange: true });
    const resFallback = await streamValidatedUploadToR2({
      body: createChunkedStream(largeCdZip, 32_768),
      contentLengthHeader: String(largeCdZip.byteLength),
      bucket: fullGetBucket,
      r2Key: 'uploads/2026-12/large-cd-fallback.zip',
    });
    expect(resFallback.entryCount).toBe(8_000);
    expect(fullGetBucket.get).toHaveBeenCalledTimes(1);
  });

  it('streams an exact 10,000,000-byte valid ZIP with bounded memory (no whole-file buffering) and rejects 10,000,001 bytes with 413', async () => {
    let streamedBytesToR2 = 0;
    let r2PutCalls = 0;
    const arrayBufferSpy = vi.spyOn(Response.prototype, 'arrayBuffer');

    const streamingSinkBucket = {
      put: vi.fn(async (key: string, value: ReadableStream<Uint8Array>) => {
        r2PutCalls += 1;
        const reader = value.getReader();
        try {
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if (chunk) {
              streamedBytesToR2 += chunk.byteLength;
            }
          }
        } finally {
          reader.releaseLock();
        }
        return { key, size: streamedBytesToR2 };
      }),
    };

    const heapBefore = process.memoryUsage().heapUsed;
    const exact10MBResult = await streamValidatedUploadToR2({
      body: createExactSizeStreamingZip(10_000_000),
      contentLengthHeader: '10000000',
      fileName: 'exact-10mb-package.zip',
      bucket: streamingSinkBucket,
      r2Key: 'uploads/2026-12/exact-10mb.zip',
    });
    const heapAfter = process.memoryUsage().heapUsed;

    expect(exact10MBResult).toEqual({
      r2Key: 'uploads/2026-12/exact-10mb.zip',
      mimeType: 'application/zip',
      extension: 'zip',
      sizeBytes: 10_000_000,
      entryCount: 1,
    });
    expect(streamedBytesToR2).toBe(10_000_000);
    expect(r2PutCalls).toBe(1);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(heapAfter - heapBefore).toBeLessThan(15_000_000);
    arrayBufferSpy.mockRestore();

    // 10,000,001 bytes -> 413 FILE_TOO_LARGE with r2Written === false
    let overLimitCancelled = false;
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(new Uint8Array(128), 64, {
          onCancel: () => {
            overLimitCancelled = true;
          },
        }),
        contentLengthHeader: '10000001',
        fileName: 'too-large.zip',
        bucket: streamingSinkBucket,
        r2Key: 'uploads/2026-12/too-large.zip',
      }),
    ).rejects.toMatchObject({
      status: 413,
      code: 'FILE_TOO_LARGE',
      r2Written: false,
    });
    expect(overLimitCancelled).toBe(true);
    expect(r2PutCalls).toBe(1);
  });

  it('rejects missing Content-Length (411), 0-byte (400), Content-Encoding (415), 22-byte empty ZIP (415), and disguised PDF/PNG/EXE (415) with r2Written === false', async () => {
    const bucket = createMockR2Bucket();
    const smallValidZip = zipSync({ 'a.txt': new TextEncoder().encode('hello') });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(smallValidZip, 32),
        contentLengthHeader: null,
        bucket,
        r2Key: 'uploads/2026-12/no-len.zip',
      }),
    ).rejects.toMatchObject({
      status: 411,
      code: 'LENGTH_REQUIRED',
      r2Written: false,
    });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(smallValidZip, 32),
        contentLengthHeader: '12.5',
        bucket,
        r2Key: 'uploads/2026-12/bad-len.zip',
      }),
    ).rejects.toMatchObject({
      status: 411,
      code: 'LENGTH_REQUIRED',
      r2Written: false,
    });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(new Uint8Array(0), 32),
        contentLengthHeader: '0',
        bucket,
        r2Key: 'uploads/2026-12/zero.zip',
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'EMPTY_FILE',
      r2Written: false,
    });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(smallValidZip, 32),
        contentLengthHeader: String(smallValidZip.byteLength),
        contentEncodingHeader: 'gzip',
        bucket,
        r2Key: 'uploads/2026-12/gzip.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'UNSUPPORTED_CONTENT_ENCODING',
      r2Written: false,
    });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(smallValidZip, 32),
        contentLengthHeader: String(smallValidZip.byteLength),
        fileName: 'archive.rar',
        bucket,
        r2Key: 'uploads/2026-12/rar.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      r2Written: false,
    });

    // 22-byte empty ZIP (PK\x05\x06 + 18 zero bytes) -> 415 EMPTY_OR_INVALID_ZIP
    const emptyZip22 = new Uint8Array(22);
    emptyZip22.set([0x50, 0x4b, 0x05, 0x06], 0);
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(emptyZip22, 22),
        contentLengthHeader: '22',
        bucket,
        r2Key: 'uploads/2026-12/empty22.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'EMPTY_OR_INVALID_ZIP',
      r2Written: false,
    });

    // PDF, PNG, EXE >= 120 bytes disguised as .zip -> 415 INVALID_ZIP_SIGNATURE & stream cancelled immediately
    const disguisedPayloads: [string, Uint8Array][] = [
      ['fake-pdf.zip', new TextEncoder().encode(`%PDF-1.7\n${'0123456789'.repeat(15)}\n%%EOF`)],
      [
        'fake-png.zip',
        (() => {
          const b = new Uint8Array(140);
          b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
          return b;
        })(),
      ],
      [
        'fake-exe.zip',
        (() => {
          const b = new Uint8Array(140);
          b.set([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00], 0);
          return b;
        })(),
      ],
    ];

    for (const [name, fakeBytes] of disguisedPayloads) {
      let cancelled = false;
      await expect(
        streamValidatedUploadToR2({
          body: createChunkedStream(fakeBytes, 16, {
            onCancel: () => {
              cancelled = true;
            },
          }),
          contentLengthHeader: String(fakeBytes.byteLength),
          fileName: name,
          bucket,
          r2Key: `uploads/2026-12/${name}`,
        }),
      ).rejects.toMatchObject({
        status: 415,
        code: 'INVALID_ZIP_SIGNATURE',
        r2Written: false,
      });
      expect(cancelled).toBe(true);
    }

    // First LFH with impossible fileNameLength (> contentLength - 98) -> 415 CORRUPT_ZIP_HEADER
    const corruptLfh = new Uint8Array(150);
    const corruptView = new DataView(corruptLfh.buffer);
    corruptView.setUint32(0, 0x04034b50, true);
    corruptView.setUint16(26, 200, true);
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(corruptLfh, 30),
        contentLengthHeader: '150',
        bucket,
        r2Key: 'uploads/2026-12/corrupt-lfh.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'CORRUPT_ZIP_HEADER',
      r2Written: false,
    });

    expect(bucket.put).not.toHaveBeenCalled();
  });

  it('throws 415 INVALID_ZIP_STRUCTURE (or 400 CONTENT_LENGTH_MISMATCH) with r2Written === true without swallowing bucket.delete when post-sniff structure fails', async () => {
    const bucket = createMockR2Bucket();

    // 1. Forged valid 30-byte LFH PK\x03\x04 followed by random garbage (no EOCD)
    const forgedLfhGarbage = new Uint8Array(180);
    const forgedView = new DataView(forgedLfhGarbage.buffer);
    forgedView.setUint32(0, 0x04034b50, true);
    forgedView.setUint16(4, 20, true);
    forgedView.setUint16(26, 5, true);
    forgedLfhGarbage.set(new TextEncoder().encode('a.txt'), 30);
    for (let i = 35; i < forgedLfhGarbage.byteLength; i++) {
      forgedLfhGarbage[i] = 0xaa;
    }

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(forgedLfhGarbage, 32),
        contentLengthHeader: String(forgedLfhGarbage.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/forged-garbage.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'INVALID_ZIP_STRUCTURE',
      r2Written: true,
    });
    expect(bucket.delete).not.toHaveBeenCalled();
    expect(bucket.objects.has('uploads/2026-12/forged-garbage.zip')).toBe(true);

    // 2. Multi-disk EOCD (`diskNum = 1`) -> 415 INVALID_ZIP_STRUCTURE with r2Written === true
    const multiDiskZip = zipSync({ 'part.txt': new TextEncoder().encode('split volume') });
    const mdView = new DataView(
      multiDiskZip.buffer,
      multiDiskZip.byteOffset,
      multiDiskZip.byteLength,
    );
    mdView.setUint16(multiDiskZip.byteLength - 22 + 4, 1, true);
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(multiDiskZip, 64),
        contentLengthHeader: String(multiDiskZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/multidisk.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'INVALID_ZIP_STRUCTURE',
      r2Written: true,
    });

    // 3. Real ZIP with tampered EOCD Central Directory offset
    const tamperedCdOffsetZip = zipSync({
      'doc.txt': new TextEncoder().encode('authentic payload'),
    });
    const cdTamperView = new DataView(
      tamperedCdOffsetZip.buffer,
      tamperedCdOffsetZip.byteOffset,
      tamperedCdOffsetZip.byteLength,
    );
    cdTamperView.setUint32(tamperedCdOffsetZip.byteLength - 22 + 16, 12, true);

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(tamperedCdOffsetZip, 64),
        contentLengthHeader: String(tamperedCdOffsetZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/tampered-cd-offset.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'INVALID_ZIP_STRUCTURE',
      r2Written: true,
    });

    // 4. Real ZIP with tampered CDH localHeaderOffset pointing to non-LFH position
    const tamperedEntryOffsetZip = zipSync({
      'first.txt': new TextEncoder().encode('first file content'),
      'second.txt': new TextEncoder().encode('second file content'),
    });
    const entryView = new DataView(
      tamperedEntryOffsetZip.buffer,
      tamperedEntryOffsetZip.byteOffset,
      tamperedEntryOffsetZip.byteLength,
    );
    const eocd2 = tamperedEntryOffsetZip.byteLength - 22;
    const cdStart2 = entryView.getUint32(eocd2 + 16, true);
    const firstCdNameLen = entryView.getUint16(cdStart2 + 28, true);
    const firstCdExtraLen = entryView.getUint16(cdStart2 + 30, true);
    const firstCdCommentLen = entryView.getUint16(cdStart2 + 32, true);
    const secondCdPos = cdStart2 + 46 + firstCdNameLen + firstCdExtraLen + firstCdCommentLen;
    entryView.setUint32(secondCdPos + 42, 31, true);

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(tamperedEntryOffsetZip, 64),
        contentLengthHeader: String(tamperedEntryOffsetZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/tampered-lh-offset.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'INVALID_ZIP_STRUCTURE',
      r2Written: true,
    });

    // 5. Real ZIP with tampered CDH CRC32 mismatching LFH CRC32
    const tamperedCrcZip = zipSync({
      'crc.txt': new TextEncoder().encode('verify crc consistency'),
    });
    const crcView = new DataView(
      tamperedCrcZip.buffer,
      tamperedCrcZip.byteOffset,
      tamperedCrcZip.byteLength,
    );
    const cdStart3 = crcView.getUint32(tamperedCrcZip.byteLength - 22 + 16, true);
    crcView.setUint32(
      cdStart3 + 16,
      (crcView.getUint32(cdStart3 + 16, true) ^ 0xffffffff) >>> 0,
      true,
    );

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(tamperedCrcZip, 64),
        contentLengthHeader: String(tamperedCrcZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/tampered-crc.zip',
      }),
    ).rejects.toMatchObject({
      status: 415,
      code: 'INVALID_ZIP_STRUCTURE',
      r2Written: true,
    });

    // 6. Mid-stream truncation AND overflow after 30-byte prefix sniff -> 400 CONTENT_LENGTH_MISMATCH (r2Written === true)
    const validZip = zipSync({ 'hello.txt': new TextEncoder().encode('world-1234567890') });
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(validZip, 16, { closeEarlyAtBytes: 48 }),
        contentLengthHeader: String(validZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/truncated-midstream.zip',
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'CONTENT_LENGTH_MISMATCH',
      r2Written: true,
    });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(validZip, 32, { appendExtraBytes: new Uint8Array(12) }),
        contentLengthHeader: String(validZip.byteLength),
        bucket,
        r2Key: 'uploads/2026-12/overflow-midstream.zip',
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'CONTENT_LENGTH_MISMATCH',
      r2Written: true,
    });

    expect(bucket.delete).not.toHaveBeenCalled();
  });

  it('validates receipt generation, SHA-256 digests, and validateAndSanitizeZipFileName boundary cases', async () => {
    // 2026-12-16T18:30:00Z === 2026-12-17 02:30:00 Beijing Time (UTC+8)
    const utcEvening = Date.parse('2026-12-16T18:30:00Z');
    const receipt = generateReceipt(utcEvening);
    expect(receipt).toMatch(/^F261217-[0-9A-HJ-NP-TV-Z]{10}$/);
    expect(buildR2ObjectKey('f47ac10b-58cc-4372-a567-0e02b2c3d479', 'zip', utcEvening)).toBe(
      'uploads/2026-12/f47ac10b-58cc-4372-a567-0e02b2c3d479.zip',
    );

    const h1 = await sha256Hex('{"answers":{"companyName":"测试"}}');
    const h2 = await sha256Hex('{"answers":{"companyName":"测试"}}');
    const h3 = await sha256Hex('{"answers":{"companyName":"测试 "}}');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    expect(decodeAndSanitizeFileName(encodeURIComponent('../报告.pdf'))).toBe('报告.pdf');

    const invalidInputs: (string | null | undefined)[] = [
      null,
      undefined,
      '',
      '   ',
      '.zip',
      'README',
      'archive.rar',
      'archive.7z',
      'certificate.pdf',
      'a.zip.exe',
      'test.zip.',
      encodeURIComponent('恶意程序.zip.exe'),
    ];
    for (const bad of invalidInputs) {
      expect(validateAndSanitizeZipFileName(bad)).toEqual({
        valid: false,
        error: '错误：仅允许上传 .zip 格式压缩包',
      });
    }

    expect(validateAndSanitizeZipFileName('medical-pack.zip')).toEqual({
      valid: true,
      sanitizedName: 'medical-pack.zip',
    });
    expect(
      validateAndSanitizeZipFileName(encodeURIComponent('C:\\fakepath\\企业申报附件:2026?.ZIP')),
    ).toEqual({
      valid: true,
      sanitizedName: '企业申报附件2026.zip',
    });
    expect(validateAndSanitizeZipFileName('../../uploads/测试包.Zip')).toEqual({
      valid: true,
      sanitizedName: '测试包.zip',
    });

    expect(validateAndSanitizeZipFileName(':*?"<>|.ZIP')).toEqual({
      valid: true,
      sanitizedName: 'attachment.zip',
    });

    const longZipHeader = encodeURIComponent(
      `../../etc/${'高端医疗装备应用示范项目申报佐证材料汇编'.repeat(5)}.ZIP`,
    );
    const longResult = validateAndSanitizeZipFileName(longZipHeader);
    expect(longResult.valid).toBe(true);
    if (longResult.valid) {
      expect(longResult.sanitizedName.endsWith('.zip')).toBe(true);
      expect(longResult.sanitizedName.includes('/')).toBe(false);
      expect(longResult.sanitizedName.includes('..')).toBe(false);
      expect(longResult.sanitizedName.includes('\uFFFD')).toBe(false);
      expect(new TextEncoder().encode(longResult.sanitizedName).byteLength).toBeLessThanOrEqual(
        180,
      );
    }
  });
});
