import { InvalidImageError, type Result } from './errors.js';

export type WebpImageChunk = 'VP8 ' | 'VP8L' | 'VP8X';

export type WebpIssue =
  | 'empty'
  | 'too-short'
  | 'bad-riff-signature'
  | 'bad-webp-signature'
  | 'bad-riff-length'
  | 'truncated-chunk-header'
  | 'truncated-chunk-data'
  | 'bad-chunk-id'
  | 'missing-image-chunk';

export interface WebpChunkInfo {
  readonly id: string;
  readonly byteSize: number;
  readonly offset: number;
}

export interface WebpInfo {
  /** RIFF declared size (file size minus the 8-byte RIFF header). */
  readonly riffSize: number;
  readonly chunks: readonly WebpChunkInfo[];
  readonly imageChunk: WebpImageChunk;
}

export type WebpValidationResult =
  | { readonly ok: true; readonly value: WebpInfo }
  | { readonly ok: false; readonly reason: WebpIssue; readonly message: string };

const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const IMAGE_CHUNKS: readonly string[] = ['VP8 ', 'VP8L', 'VP8X'];

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) +
    (bytes[offset + 1] ?? 0) * 0x100 +
    (bytes[offset + 2] ?? 0) * 0x10000 +
    (bytes[offset + 3] ?? 0) * 0x1000000
  );
}

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function fail(reason: WebpIssue, message: string): WebpValidationResult {
  return { ok: false, reason, message };
}

/**
 * Validates the RIFF/WebP container structure without decoding pixels.
 * The input is only read, never modified. This deliberately does not claim
 * full WebP decode validation.
 */
export function validateWebp(bytes: Uint8Array): WebpValidationResult {
  if (bytes.length === 0) return fail('empty', 'The image is empty.');
  if (bytes.length < RIFF_HEADER_BYTES) return fail('too-short', 'The image is too short.');

  if (readFourCc(bytes, 0) !== 'RIFF') {
    return fail('bad-riff-signature', 'Missing RIFF signature.');
  }
  if (readFourCc(bytes, 8) !== 'WEBP') {
    return fail('bad-webp-signature', 'Missing WEBP signature.');
  }

  const riffSize = readU32LE(bytes, 4);
  if (riffSize < 4 || riffSize + 8 !== bytes.length) {
    return fail('bad-riff-length', 'RIFF length does not match the actual byte length.');
  }

  const chunks: WebpChunkInfo[] = [];
  let offset = RIFF_HEADER_BYTES;
  let imageChunk: WebpImageChunk | undefined;

  while (offset < bytes.length) {
    if (bytes.length - offset < CHUNK_HEADER_BYTES) {
      return fail('truncated-chunk-header', 'A WebP chunk header is truncated.');
    }

    const id = readFourCc(bytes, offset);
    for (let index = 0; index < 4; index += 1) {
      const code = id.charCodeAt(index);
      if (code < 0x20 || code > 0x7e) {
        return fail('bad-chunk-id', 'A WebP chunk has an invalid identifier.');
      }
    }

    const byteSize = readU32LE(bytes, offset + 4);
    const dataStart = offset + CHUNK_HEADER_BYTES;
    const paddedEnd = dataStart + byteSize + (byteSize % 2);
    if (dataStart + byteSize > bytes.length || paddedEnd > bytes.length) {
      return fail('truncated-chunk-data', 'A WebP chunk extends beyond the file.');
    }

    if (chunks.length === 0) {
      if (!IMAGE_CHUNKS.includes(id)) {
        return fail('missing-image-chunk', 'The first WebP chunk is not an image chunk.');
      }
      imageChunk = id as WebpImageChunk;
    }

    chunks.push({ id, byteSize, offset });
    offset = paddedEnd;
  }

  if (imageChunk === undefined || chunks.length === 0) {
    return fail('missing-image-chunk', 'No WebP image chunk was found.');
  }

  return { ok: true, value: { riffSize, chunks, imageChunk } };
}

/** Convenience wrapper that produces the typed error used by the writer. */
export function validateWebpImage(
  bytes: Uint8Array,
  imageIndex: number,
): Result<WebpInfo, InvalidImageError> {
  const result = validateWebp(bytes);
  if (!result.ok) return { ok: false, error: new InvalidImageError(imageIndex, result.reason) };
  return { ok: true, value: result.value };
}
