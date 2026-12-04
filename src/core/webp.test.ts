// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { padWebpToSize, TINY_WEBP_BYTES, truncatedWebp } from '../../tests/fixtures/webp';
import { validateWebp, validateWebpImage } from './webp';

function copyWith(offset: number, values: readonly number[]): Uint8Array {
  const copy = TINY_WEBP_BYTES.slice();
  copy.set(values, offset);
  return copy;
}

describe('validateWebp', () => {
  it('accepts the synthetic 1x1 VP8L fixture and reports its structure', () => {
    const result = validateWebp(TINY_WEBP_BYTES);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.imageChunk).toBe('VP8L');
    expect(result.value.riffSize).toBe(TINY_WEBP_BYTES.byteLength - 8);
    expect(result.value.chunks).toEqual([{ id: 'VP8L', byteSize: 15, offset: 12 }]);
  });

  it('accepts a structurally padded WebP without modifying the input', () => {
    const snapshot = TINY_WEBP_BYTES.slice();
    const padded = padWebpToSize(1024);

    const result = validateWebp(padded);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.chunks.map((chunk) => chunk.id)).toEqual(['VP8L', 'PRIV']);
    expect(result.value.chunks[1]?.byteSize).toBe(1024 - TINY_WEBP_BYTES.byteLength - 8);
    expect(TINY_WEBP_BYTES).toEqual(snapshot);
    expect(padded.byteLength).toBe(1024);
  });

  it('rejects empty and truncated input', () => {
    const empty = validateWebp(new Uint8Array());
    expect(empty).toMatchObject({ ok: false, reason: 'empty' });

    const truncated = validateWebp(truncatedWebp());
    expect(truncated).toMatchObject({ ok: false, reason: 'bad-riff-length' });
  });

  it('rejects bad RIFF and WEBP signatures', () => {
    expect(validateWebp(copyWith(0, [0x00]))).toMatchObject({
      ok: false,
      reason: 'bad-riff-signature',
    });
    expect(validateWebp(copyWith(8, [0x58]))).toMatchObject({
      ok: false,
      reason: 'bad-webp-signature',
    });
  });

  it('rejects a first chunk that is not VP8/VP8L/VP8X', () => {
    const junk = copyWith(12, [0x4a, 0x55, 0x4e, 0x4b]); // "JUNK"
    expect(validateWebp(junk)).toMatchObject({ ok: false, reason: 'missing-image-chunk' });
  });

  it('rejects truncated chunk headers and payloads', () => {
    const headerOnly = new Uint8Array(16);
    headerOnly.set([0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    expect(validateWebp(headerOnly)).toMatchObject({
      ok: false,
      reason: 'truncated-chunk-header',
    });

    const oversizedChunk = copyWith(16, [0xff, 0xff, 0x00, 0x00]);
    expect(validateWebp(oversizedChunk)).toMatchObject({
      ok: false,
      reason: 'truncated-chunk-data',
    });
  });

  it('wraps failures in the typed invalid-image error', () => {
    const result = validateWebpImage(new Uint8Array([1, 2, 3]), 2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('invalid-image');
    expect(result.error.imageIndex).toBe(2);
    expect(result.error.reason).toBe('too-short');
  });
});
