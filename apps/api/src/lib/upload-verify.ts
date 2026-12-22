import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { ERROR_CODES, type ALLOWED_IMAGE_MIMES } from '@civicops/contracts';
import { AppError } from './errors.js';

export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number];

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Pure magic-byte image MIME sniffer (JPEG, PNG, WebP).
 * Rejects SVG, HTML, scripts, PDFs, and spoofed Content-Type headers.
 */
export function sniffImageMime(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length < 3) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

export function extForMime(mime: AllowedImageMime): 'jpg' | 'png' | 'webp' {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
  }
}

export function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sanitizeFilename(raw: string): string {
  const base = basename(raw.replace(/\\/g, '/'));
  let out = '';
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    const ch = base[i] ?? '';
    out += /[<>:"/\\|?*]/.test(ch) ? '_' : ch;
  }
  const cleaned = out.trim().slice(0, 200);
  return cleaned.length > 0 ? cleaned : 'attachment';
}

export interface VerifiedUpload {
  mimeType: AllowedImageMime;
  sizeBytes: number;
  checksumSha256: string;
}

export function verifyUploadBuffer(
  buffer: Buffer,
  options: {
    declaredMime?: string;
    expectedSizeBytes?: number;
    expectedSha256?: string;
    maxBytes?: number;
  } = {},
): VerifiedUpload {
  const maxBytes = options.maxBytes ?? MAX_UPLOAD_BYTES;
  if (buffer.length === 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Uploaded file is empty.');
  }
  if (buffer.length > maxBytes) {
    throw new AppError(
      413,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Uploaded file exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  const detectedMime = sniffImageMime(buffer);
  if (!detectedMime) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      'Only valid JPEG, PNG, and WebP images are accepted.',
    );
  }

  if (options.declaredMime && options.declaredMime !== detectedMime) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      `Declared MIME type "${options.declaredMime}" does not match file signature "${detectedMime}".`,
    );
  }

  if (
    options.expectedSizeBytes !== undefined &&
    options.expectedSizeBytes !== buffer.length
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Uploaded file size does not match expected size.',
      { expected: options.expectedSizeBytes, actual: buffer.length },
    );
  }

  const checksumSha256 = sha256Buffer(buffer);
  if (
    options.expectedSha256 &&
    options.expectedSha256.toLowerCase() !== checksumSha256.toLowerCase()
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Uploaded file checksum mismatch.',
    );
  }

  return {
    mimeType: detectedMime,
    sizeBytes: buffer.length,
    checksumSha256,
  };
}
