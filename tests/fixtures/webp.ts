/**
 * Synthetic WebP fixtures for byte-accounting tests.
 *
 * TINY_WEBP is a real 1x1 lossless WebP produced by libwebp (red pixel).
 * Its bytes are embedded so tests need no network or encoder:
 *   RIFF <28-byte payload> WEBP
 *     VP8L chunk: 15-byte lossless bitstream + 1 pad byte
 *
 * padWebpToSize appends a private "PRIV" ancillary chunk and updates the
 * RIFF length so the result remains structurally valid at an exact even
 * size. This is a container fixture for exercising byte accounting, not a
 * photographic encoder.
 */

export const TINY_WEBP_BYTES: Uint8Array = new Uint8Array([
  // "RIFF" <28-byte payload> "WEBP"
  0x52, 0x49, 0x46, 0x46, 0x1c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  // "VP8L" chunk, 15-byte payload
  0x56, 0x50, 0x38, 0x4c, 0x0f, 0x00, 0x00, 0x00,
  // VP8L lossless bitstream for a 1x1 red pixel
  0x2f, 0x00, 0x00, 0x00, 0x00, 0x07, 0x10, 0xf5, 0x8f, 0xfe, 0x07, 0x22, 0xa2, 0xff, 0x01,
  // pad byte for the odd-sized VP8L payload
  0x00,
]);

export const TINY_WEBP_SIZE = TINY_WEBP_BYTES.byteLength;

/**
 * Returns a structurally valid WebP of exactly targetBytes (must be even
 * and at least 8 bytes larger than the base fixture) by appending a private
 * padding chunk. The input fixture is not modified.
 */
export function padWebpToSize(
  targetBytes: number,
  base: Uint8Array = TINY_WEBP_BYTES,
): Uint8Array {
  const minSize = base.byteLength + 8;
  if (!Number.isSafeInteger(targetBytes) || targetBytes < minSize || targetBytes % 2 !== 0) {
    throw new RangeError(
      `Synthetic WebP target must be an even integer >= ${minSize}; received ${targetBytes}.`,
    );
  }

  const paddingSize = targetBytes - minSize;
  const padded = new Uint8Array(targetBytes);
  padded.set(base, 0);

  const view = new DataView(padded.buffer);
  view.setUint32(4, targetBytes - 8, true);

  const chunkOffset = base.byteLength;
  padded.set([0x50, 0x52, 0x49, 0x56], chunkOffset); // "PRIV"
  view.setUint32(chunkOffset + 4, paddingSize, true);
  return padded;
}

/** A copy with a broken RIFF length, for rejection tests. */
export function truncatedWebp(): Uint8Array {
  return TINY_WEBP_BYTES.slice(0, TINY_WEBP_BYTES.byteLength - 2);
}
