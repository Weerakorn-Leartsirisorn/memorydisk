import { describe, expect, it, vi } from 'vitest';
import { TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import {
  createWebpImageEncoder,
  type CanvasEncoder,
  type DecodedEncodeSource,
} from './webpEncoder';

function blobOf(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type });
}

function decoded(close = vi.fn()): DecodedEncodeSource {
  return {
    source: {} as CanvasImageSource,
    width: 1600,
    height: 1200,
    close,
  };
}

const sourceFile = new File([new Uint8Array([1, 2, 3])], 'source.jpg', {
  type: 'image/jpeg',
});

describe('browser WebP encoder adapter', () => {
  it('encodes the original file and returns actual WebP bytes and target dimensions', async () => {
    const close = vi.fn();
    const canvasEncode: CanvasEncoder = vi.fn(async () =>
      blobOf(TINY_WEBP_BYTES, 'image/webp'),
    );
    const encoder = createWebpImageEncoder({
      decode: async () => decoded(close),
      canvasEncode,
    });

    const result = await encoder(sourceFile, {
      id: 'memory-1',
      maxEdge: 960,
      quality: 0.5,
    });

    expect(result).toMatchObject({ id: 'memory-1', width: 960, height: 720 });
    expect(result.byteSize).toBe(TINY_WEBP_BYTES.byteLength);
    expect(result.bytes).toEqual(TINY_WEBP_BYTES);
    expect(canvasEncode).toHaveBeenCalledWith({
      source: expect.anything(),
      width: 960,
      height: 720,
      quality: 0.5,
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('fails clearly when the browser silently returns a non-WebP type', async () => {
    const close = vi.fn();
    const encoder = createWebpImageEncoder({
      decode: async () => decoded(close),
      canvasEncode: async () => blobOf(TINY_WEBP_BYTES, 'image/png'),
    });

    await expect(
      encoder(sourceFile, { id: 'memory-1', maxEdge: 1280, quality: 0.8 }),
    ).rejects.toThrow(/image\/png instead of image\/webp/);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('fails when the encoder returns invalid WebP bytes', async () => {
    const encoder = createWebpImageEncoder({
      decode: async () => decoded(),
      canvasEncode: async () => blobOf(new Uint8Array([1, 2, 3]), 'image/webp'),
    });

    await expect(
      encoder(sourceFile, { id: 'memory-1', maxEdge: 1280, quality: 0.8 }),
    ).rejects.toThrow(/invalid WebP bytes/);
  });

  it('closes the decoded source when canvas encoding throws', async () => {
    const close = vi.fn();
    const encoder = createWebpImageEncoder({
      decode: async () => decoded(close),
      canvasEncode: async () => {
        throw new Error('Canvas failed.');
      },
    });

    await expect(
      encoder(sourceFile, { id: 'memory-1', maxEdge: 1280, quality: 0.8 }),
    ).rejects.toThrow('Canvas failed.');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('checks cancellation immediately after canvas encoding resolves', async () => {
    const controller = new AbortController();
    const close = vi.fn();
    const encoder = createWebpImageEncoder({
      decode: async () => decoded(close),
      canvasEncode: async () => {
        controller.abort();
        return blobOf(TINY_WEBP_BYTES, 'image/webp');
      },
    });

    await expect(
      encoder(sourceFile, {
        id: 'memory-1',
        maxEdge: 1280,
        quality: 0.8,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(close).toHaveBeenCalledTimes(1);
  });
});