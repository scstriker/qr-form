export const MAX_UPLOAD_BYTES = 20_000_000;

const HEADER_SNIFF_BYTES = 16;

export type DetectedFileType = {
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'pdf' | 'png' | 'jpg' | 'webp';
  category: 'pdf' | 'image';
};

export type UploadValidationStatus = 400 | 411 | 413 | 415;

export class UploadValidationError extends Error {
  public readonly status: UploadValidationStatus;
  public readonly code: string;

  constructor(status: UploadValidationStatus, code: string, message: string) {
    const normalizedMessage = message.startsWith('错误：') ? message : `错误：${message}`;
    super(normalizedMessage);
    this.name = 'UploadValidationError';
    this.status = status;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface StreamValidatedUploadParams {
  body: ReadableStream<Uint8Array> | null;
  contentLengthHeader: string | null;
  contentEncodingHeader?: string | null;
  contentTypeHeader?: string | null;
  allowedAccept: ('image' | 'pdf')[];
  maxBytes?: number;
  bucket: {
    put(key: string, value: ReadableStream<Uint8Array>, options?: unknown): Promise<unknown>;
  };
  buildR2Key: (ext: DetectedFileType['ext']) => string;
}

export interface StreamValidatedUploadResult {
  r2Key: string;
  sizeBytes: number;
  mimeType: DetectedFileType['mimeType'];
  ext: DetectedFileType['ext'];
  category: DetectedFileType['category'];
  detected: DetectedFileType;
}

/**
 * Inspects up to the first 16 bytes of a binary stream to identify the real file format.
 * Only permits strict offset-0 PDF, PNG, JPEG, and WebP headers.
 * Zero image pixel dimension check and zero 64KB EXIF rejection (prevents 24MP camera photo 415 errors).
 */
export function sniffMagicBytes(header: Uint8Array): DetectedFileType | null {
  const len = header.byteLength;

  // PDF: bytes 0..4 === "%PDF-" (0x25 0x50 0x44 0x46 0x2D) strictly at offset 0
  if (
    len >= 5 &&
    header[0] === 0x25 &&
    header[1] === 0x50 &&
    header[2] === 0x44 &&
    header[3] === 0x46 &&
    header[4] === 0x2d
  ) {
    return {
      mimeType: 'application/pdf',
      ext: 'pdf',
      category: 'pdf',
    };
  }

  // PNG: bytes 0..7 === 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return {
      mimeType: 'image/png',
      ext: 'png',
      category: 'image',
    };
  }

  // JPEG: bytes 0..2 === FF D8 FF
  if (len >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return {
      mimeType: 'image/jpeg',
      ext: 'jpg',
      category: 'image',
    };
  }

  // WebP: bytes 0..3 === "RIFF" (52 49 46 46) AND bytes 8..11 === "WEBP" (57 45 42 50)
  if (
    len >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  ) {
    return {
      mimeType: 'image/webp',
      ext: 'webp',
      category: 'image',
    };
  }

  return null;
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
  contentLengthHeader: string | null,
  maxBytes: number,
): number {
  if (contentLengthHeader === null || contentLengthHeader.trim() === '') {
    throw new UploadValidationError(
      411,
      'LENGTH_REQUIRED',
      '错误：缺少 Content-Length 请求头，请重新选择文件上传',
    );
  }

  const trimmed = contentLengthHeader.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new UploadValidationError(
      400,
      'INVALID_CONTENT_LENGTH',
      '错误：Content-Length 请求头格式无效',
    );
  }

  const parsed = Number(trimmed);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new UploadValidationError(
      400,
      'INVALID_CONTENT_LENGTH',
      '错误：上传文件字节数必须大于 0，不能上传空文件',
    );
  }

  if (parsed > maxBytes) {
    throw new UploadValidationError(
      413,
      'PAYLOAD_TOO_LARGE',
      `错误：文件超过 ${formatMaxBytesLabel(maxBytes)}，请压缩后重试`,
    );
  }

  if (!Number.isSafeInteger(parsed)) {
    throw new UploadValidationError(
      400,
      'INVALID_CONTENT_LENGTH',
      '错误：Content-Length 超出安全整数范围',
    );
  }

  return parsed;
}

function describeAllowedCategories(allowedAccept: readonly ('image' | 'pdf')[]): string {
  const hasPdf = allowedAccept.includes('pdf');
  const hasImage = allowedAccept.includes('image');
  if (hasPdf && hasImage) return 'PDF 或图片（JPG/PNG/WebP）';
  if (hasPdf) return 'PDF 文档';
  if (hasImage) return '图片（JPG/PNG/WebP）';
  return '指定格式';
}

/**
 * Validates HTTP upload headers, sniffs the first 16 bytes across arbitrary chunk boundaries
 * with zero full-file buffering, and streams the exact `Content-Length` bytes into R2.
 */
export async function streamValidatedUploadToR2(
  params: StreamValidatedUploadParams,
): Promise<StreamValidatedUploadResult> {
  const {
    body,
    contentLengthHeader,
    contentEncodingHeader,
    contentTypeHeader,
    allowedAccept,
    maxBytes = MAX_UPLOAD_BYTES,
    bucket,
    buildR2Key,
  } = params;

  try {
    if (
      contentEncodingHeader != null &&
      contentEncodingHeader.trim() !== '' &&
      contentEncodingHeader.trim().toLowerCase() !== 'identity'
    ) {
      throw new UploadValidationError(
        415,
        'UNSUPPORTED_CONTENT_ENCODING',
        '错误：不支持带压缩编码的上传请求，请直接发送原始二进制流',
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
      );
    }

    const contentLength = parseValidatedContentLength(contentLengthHeader, maxBytes);

    if (!body) {
      throw new UploadValidationError(
        400,
        'EMPTY_BODY',
        '错误：请求体为空，未接收到文件数据',
      );
    }

    const reader = body.getReader();
    const prefixChunks: Uint8Array[] = [];
    let prefixLength = 0;
    let streamEnded = false;

    try {
      while (prefixLength < HEADER_SNIFF_BYTES) {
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
            );
          }
        }
      }

      if (streamEnded && prefixLength < contentLength) {
        throw new UploadValidationError(
          400,
          'CONTENT_LENGTH_MISMATCH',
          '错误：实际上传字节数少于声明长度，网络传输中断，请重试',
        );
      }
    } catch (err) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw err;
    }

    let prefix: Uint8Array;
    if (prefixChunks.length === 0) {
      prefix = new Uint8Array(0);
    } else if (prefixChunks.length === 1 && prefixChunks[0] !== undefined) {
      prefix = prefixChunks[0];
    } else {
      prefix = new Uint8Array(prefixLength);
      let offset = 0;
      for (const chunk of prefixChunks) {
        prefix.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }

    const detected = sniffMagicBytes(prefix);
    if (!detected) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw new UploadValidationError(
        415,
        'INVALID_MAGIC_BYTES',
        '错误：文件头校验未通过，仅支持真实 PDF、JPG、PNG 或 WebP 文件',
      );
    }

    if (!allowedAccept.includes(detected.category)) {
      if (!streamEnded) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
      throw new UploadValidationError(
        415,
        'FILE_CATEGORY_NOT_ALLOWED',
        `错误：当前附件仅允许上传 ${describeAllowedCategories(allowedAccept)}`,
      );
    }

    const r2Key = buildR2Key(detected.ext);
    const { readable, writable } = createFixedLengthStream(contentLength);

    let totalObservedBytes = prefix.byteLength;
    let lengthMismatchError: UploadValidationError | null = null;
    let independentPutError: unknown = null;

    const pumpRemaining = async (): Promise<void> => {
      const writer = writable.getWriter();
      writer.closed.catch(() => {});

      try {
        if (prefix.byteLength > 0) {
          await writer.write(prefix);
        }

        while (!streamEnded) {
          const { done, value } = await reader.read();
          if (done) {
            streamEnded = true;
            break;
          }
          if (value && value.byteLength > 0) {
            totalObservedBytes += value.byteLength;
            if (totalObservedBytes > contentLength) {
              lengthMismatchError = new UploadValidationError(
                400,
                'CONTENT_LENGTH_MISMATCH',
                '错误：实际上传字节数超出声明长度，请重新上传',
              );
            }
            await writer.write(value);
            if (lengthMismatchError) {
              throw lengthMismatchError;
            }
          }
        }

        if (totalObservedBytes < contentLength) {
          lengthMismatchError = new UploadValidationError(
            400,
            'CONTENT_LENGTH_MISMATCH',
            '错误：实际上传字节数少于声明长度，网络传输中断，请重试',
          );
        }

        await writer.close();
        if (lengthMismatchError) {
          throw lengthMismatchError;
        }
      } catch (err) {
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
          httpMetadata: { contentType: detected.mimeType },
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
      pumpRemaining().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      putToBucket().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    ]);

    if (lengthMismatchError) {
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

    return {
      r2Key,
      sizeBytes: contentLength,
      mimeType: detected.mimeType,
      ext: detected.ext,
      category: detected.category,
      detected,
    };
  } catch (err) {
    await cancelBodySafely(body);
    throw err;
  }
}
