import { describe, expect, it } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import {
  MAX_UPLOAD_BYTES,
  sanitizeFilename,
  sha256Buffer,
  sniffImageMime,
  verifyUploadBuffer,
} from '../src/lib/upload-verify.js';

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP_HEADER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x12, 0x00, 0x00, 0x00, // size
  0x57, 0x45, 0x42, 0x50, // WEBP
]);
const SVG_BUFFER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('upload-verify magic-byte sniffing', () => {
  it('detects JPEG, PNG, and WebP signatures', () => {
    expect(sniffImageMime(JPEG_HEADER)).toBe('image/jpeg');
    expect(sniffImageMime(PNG_HEADER)).toBe('image/png');
    expect(sniffImageMime(WEBP_HEADER)).toBe('image/webp');
  });

  it('rejects SVG, HTML, and empty/short buffers', () => {
    expect(sniffImageMime(SVG_BUFFER)).toBeNull();
    expect(sniffImageMime(Buffer.from('<html></html>'))).toBeNull();
    expect(sniffImageMime(Buffer.alloc(0))).toBeNull();
    expect(sniffImageMime(Buffer.from([0xff, 0xd8]))).toBeNull();
  });

  it('rejects spoofed SVG claiming to be image/png with 415', () => {
    expect(() =>
      verifyUploadBuffer(SVG_BUFFER, { declaredMime: 'image/png' }),
    ).toThrow(AppError);
    try {
      verifyUploadBuffer(SVG_BUFFER, { declaredMime: 'image/png' });
    } catch (err) {
      expect((err as AppError).statusCode).toBe(415);
      expect((err as AppError).code).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
  });

  it('rejects MIME mismatch between declared image/jpeg and PNG bytes', () => {
    try {
      verifyUploadBuffer(PNG_HEADER, { declaredMime: 'image/jpeg' });
      expect.fail('should have thrown');
    } catch (err) {
      expect((err as AppError).statusCode).toBe(415);
    }
  });

  it('verifies checksum and size and rejects oversized buffers', () => {
    const hash = sha256Buffer(JPEG_HEADER);
    const verified = verifyUploadBuffer(JPEG_HEADER, {
      declaredMime: 'image/jpeg',
      expectedSizeBytes: JPEG_HEADER.length,
      expectedSha256: hash,
    });
    expect(verified.mimeType).toBe('image/jpeg');
    expect(verified.checksumSha256).toBe(hash);

    expect(() =>
      verifyUploadBuffer(JPEG_HEADER, { expectedSha256: '0'.repeat(64) }),
    ).toThrow(AppError);

    try {
      verifyUploadBuffer(Buffer.alloc(MAX_UPLOAD_BYTES + 1));
      expect.fail('should have thrown');
    } catch (err) {
      expect((err as AppError).statusCode).toBe(413);
    }
  });

  it('sanitizes filenames against path traversal and control characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Windows\\evil<name>.png')).toBe('evil_name_.png');
    expect(sanitizeFilename('\u0000\u0001')).toBe('attachment');
  });
});
