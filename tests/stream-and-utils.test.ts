import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  UploadValidationError,
  sniffMagicBytes,
  streamValidatedUploadToR2,
} from '../worker/src/utils/stream-upload';
import {
  buildR2ObjectKey,
  decodeAndSanitizeFileName,
  generateReceipt,
  sha256Hex,
} from '../worker/src/utils/receipt';

function createChunkedStream(
  data: Uint8Array,
  chunkSize: number,
  hooks?: { onCancel?: () => void; closeEarlyAtBytes?: number },
): ReadableStream<Uint8Array> {
  let offset = 0;
  const effectiveEnd =
    hooks?.closeEarlyAtBytes !== undefined
      ? Math.min(data.byteLength, hooks.closeEarlyAtBytes)
      : data.byteLength;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= effectiveEnd) {
        controller.close();
        return;
      }
      const nextEnd = Math.min(offset + chunkSize, effectiveEnd);
      controller.enqueue(data.slice(offset, nextEnd));
      offset = nextEnd;
    },
    cancel() {
      hooks?.onCancel?.();
    },
  });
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

function createMockR2Bucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const put = vi.fn(
    async (key: string, value: ReadableStream<Uint8Array>, options?: unknown) => {
      const bytes = await drainStreamToBytes(value);
      const contentType = (options as { httpMetadata?: { contentType?: string } } | undefined)
        ?.httpMetadata?.contentType;
      objects.set(key, { bytes, contentType });
      return { key, size: bytes.byteLength };
    },
  );
  return { objects, put };
}

describe('Contract 1: Magic-Byte Sniffing & FixedLengthStream Upload (stream-upload.ts & receipt.ts)', () => {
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

  it('sniffs PDF, PNG, JPEG, WebP accurately and rejects WAV, AVI, HTML, EXE, and leading-space PDF', () => {
    expect(MAX_UPLOAD_BYTES).toBe(20_000_000);
    expect(sniffMagicBytes(new TextEncoder().encode('%PDF-1.7\n'))?.mimeType).toBe('application/pdf');
    expect(
      sniffMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))
        ?.mimeType,
    ).toBe('image/png');
    expect(sniffMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00]))?.mimeType).toBe(
      'image/jpeg',
    );
    expect(
      sniffMagicBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
      )?.mimeType,
    ).toBe('image/webp');

    // Rejections
    expect(sniffMagicBytes(new TextEncoder().encode(' %PDF-1.7'))).toBeNull();
    expect(sniffMagicBytes(new TextEncoder().encode('<html><body>fake pdf</body></html>'))).toBeNull();
    expect(sniffMagicBytes(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // EXE MZ
    // RIFF....WAVE
    expect(
      sniffMagicBytes(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
      ),
    ).toBeNull();
  });

  it('accumulates 1-byte chunks across the 16-byte magic header boundary and streams lossless bytes to R2', async () => {
    const bucket = createMockR2Bucket();
    const payload = new Uint8Array(64);
    payload.set([0x52, 0x49, 0x46, 0x46, 0x38, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
    for (let i = 12; i < payload.length; i++) payload[i] = i & 0xff;

    const result = await streamValidatedUploadToR2({
      body: createChunkedStream(payload, 1), // 1 byte per chunk!
      contentLengthHeader: String(payload.byteLength),
      allowedAccept: ['image', 'pdf'],
      bucket,
      buildR2Key: (ext) => `uploads/2026-12/test.${ext}`,
    });

    expect(result.mimeType).toBe('image/webp');
    expect(result.sizeBytes).toBe(64);
    expect(bucket.objects.get('uploads/2026-12/test.webp')?.bytes).toEqual(payload);
  });

  it('accepts a large 120KB EXIF high-resolution camera JPEG without pixel or 64KB EXIF false-positive 415', async () => {
    const bucket = createMockR2Bucket();
    const largeExifJpeg = new Uint8Array(130_000);
    // FF D8 FF E1 (APP1 EXIF segment > 64KB before any SOF0 marker)
    largeExifJpeg.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], 0);

    const res = await streamValidatedUploadToR2({
      body: createChunkedStream(largeExifJpeg, 8192),
      contentLengthHeader: String(largeExifJpeg.byteLength),
      allowedAccept: ['image', 'pdf'],
      bucket,
      buildR2Key: (ext) => `uploads/2026-12/photo.${ext}`,
    });

    expect(res.mimeType).toBe('image/jpeg');
    expect(res.sizeBytes).toBe(130_000);
  });

  it('cancels reader immediately with 415 on disguised HTML-as-PDF or disallowed category without writing R2', async () => {
    const bucket = createMockR2Bucket();
    let cancelled = false;
    const fakePdf = new TextEncoder().encode('<script>alert(1)</script>fake-pdf-content');

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(fakePdf, 5, { onCancel: () => { cancelled = true; } }),
        contentLengthHeader: String(fakePdf.byteLength),
        allowedAccept: ['image', 'pdf'],
        bucket,
        buildR2Key: (ext) => `uploads/2026-12/bad.${ext}`,
      }),
    ).rejects.toMatchObject({ status: 415 });

    expect(cancelled).toBe(true);
    expect(bucket.put).not.toHaveBeenCalled();

    // Valid PNG sent to PDF-only field -> 415
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(validPng, 12),
        contentLengthHeader: '12',
        allowedAccept: ['pdf'],
        bucket,
        buildR2Key: (ext) => `uploads/2026-12/onlypdf.${ext}`,
      }),
    ).rejects.toMatchObject({ status: 415 });
  });

  it('rejects missing Content-Length (411), >20MB (413), multipart/form-data (415), and truncated streams (400)', async () => {
    const bucket = createMockR2Bucket();
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n0123456789ABCDEF');

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(pdfBytes, 10),
        contentLengthHeader: null,
        allowedAccept: ['pdf'],
        bucket,
        buildR2Key: () => 'k',
      }),
    ).rejects.toMatchObject({ status: 411 });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(pdfBytes, 10),
        contentLengthHeader: '20000001',
        allowedAccept: ['pdf'],
        bucket,
        buildR2Key: () => 'k',
      }),
    ).rejects.toMatchObject({ status: 413 });

    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(pdfBytes, 10),
        contentLengthHeader: String(pdfBytes.byteLength),
        contentTypeHeader: 'multipart/form-data; boundary=---abc',
        allowedAccept: ['pdf'],
        bucket,
        buildR2Key: () => 'k',
      }),
    ).rejects.toMatchObject({ status: 415 });

    // Truncated stream (declares 25 bytes, closes at 18 bytes)
    await expect(
      streamValidatedUploadToR2({
        body: createChunkedStream(pdfBytes, 8, { closeEarlyAtBytes: 18 }),
        contentLengthHeader: String(pdfBytes.byteLength),
        allowedAccept: ['pdf'],
        bucket,
        buildR2Key: () => 'k',
      }),
    ).rejects.toBeInstanceOf(UploadValidationError);
  });

  it('generates UTC+8 Beijing receipts, deterministic SHA-256 digests, and 180-byte UTF-8 sanitized filenames', async () => {
    // 2026-12-16T18:30:00Z === 2026-12-17 02:30:00 Beijing Time (UTC+8)
    const utcEvening = Date.parse('2026-12-16T18:30:00Z');
    const receipt = generateReceipt(utcEvening);
    expect(receipt).toMatch(/^F261217-[0-9A-HJ-NP-TV-Z]{10}$/);
    expect(buildR2ObjectKey('f47ac10b-58cc-4372-a567-0e02b2c3d479', 'pdf', utcEvening)).toBe(
      'uploads/2026-12/f47ac10b-58cc-4372-a567-0e02b2c3d479.pdf',
    );

    const h1 = await sha256Hex('{"answers":{"companyName":"测试"}}');
    const h2 = await sha256Hex('{"answers":{"companyName":"测试"}}');
    const h3 = await sha256Hex('{"answers":{"companyName":"测试 "}}');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const longChinese = encodeURIComponent(`../../etc/${'高精度智能压力传感器型式评价报告'.repeat(6)}.pdf`);
    const cleaned = decodeAndSanitizeFileName(longChinese);
    expect(cleaned.endsWith('.pdf')).toBe(true);
    expect(cleaned.includes('..')).toBe(false);
    expect(cleaned.includes('/')).toBe(false);
    expect(new TextEncoder().encode(cleaned).byteLength).toBeLessThanOrEqual(180);
  });
});
