import type { WebpInfo } from './webp';

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Reads canvas dimensions from the first WebP image chunk header, before any
 * pixel decode. Returns null when the header is missing or malformed.
 * `info` must come from validateWebp for the same bytes.
 */
export function readWebpDimensions(bytes: Uint8Array, info: WebpInfo): ImageDimensions | null {
  const chunk = info.chunks[0];
  if (chunk === undefined) return null;

  const start = chunk.offset + 8;
  const byte = (index: number): number => bytes[start + index] ?? 0;

  let width: number;
  let height: number;

  if (chunk.id === 'VP8 ') {
    if (chunk.byteSize < 10) return null;
    // Key frame bit must be 0 and the start code must be present.
    if ((byte(0) & 1) !== 0) return null;
    if (byte(3) !== 0x9d || byte(4) !== 0x01 || byte(5) !== 0x2a) return null;
    width = (byte(6) | (byte(7) << 8)) & 0x3fff;
    height = (byte(8) | (byte(9) << 8)) & 0x3fff;
  } else if (chunk.id === 'VP8L') {
    if (chunk.byteSize < 5 || byte(0) !== 0x2f) return null;
    const bits = (byte(1) | (byte(2) << 8) | (byte(3) << 16) | (byte(4) << 24)) >>> 0;
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (chunk.id === 'VP8X') {
    if (chunk.byteSize < 10) return null;
    width = 1 + (byte(4) | (byte(5) << 8) | (byte(6) << 16));
    height = 1 + (byte(7) | (byte(8) << 8) | (byte(9) << 16));
  } else {
    return null;
  }

  if (width <= 0 || height <= 0) return null;
  return { width, height };
}
