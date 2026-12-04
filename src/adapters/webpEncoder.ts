import {
  targetDimensions,
  type EncodedImage,
  type ImageEncoder,
} from '../core/compression';
import { validateWebp } from '../core/webp';
import { createObjectUrl, revokeObjectUrl } from './objectUrls';

export interface CanvasEncodeRequest {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly quality: number;
}

/** Injectable canvas encoder seam; the default uses real browser canvases. */
export type CanvasEncoder = (request: CanvasEncodeRequest) => Promise<Blob>;

export interface DecodedEncodeSource {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly close: () => void;
}

export type EncodeSourceDecoder = (
  file: File,
  signal?: AbortSignal,
) => Promise<DecodedEncodeSource>;

function abortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Writing was canceled.', 'AbortError');
  }
  const error = new Error('Writing was canceled.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}

async function decodeWithBitmap(
  file: File,
  signal: AbortSignal | undefined,
): Promise<DecodedEncodeSource> {
  const bitmap = await createImageBitmap(file);
  if (signal?.aborted === true) {
    bitmap.close();
    throw abortError();
  }
  return {
    source: bitmap,
    width: bitmap.width,
    height: bitmap.height,
    close: () => bitmap.close(),
  };
}

async function decodeWithImageElement(
  file: File,
  signal: AbortSignal | undefined,
): Promise<DecodedEncodeSource> {
  const url = createObjectUrl(file);
  const image = new Image();

  try {
    throwIfAborted(signal);
    if (typeof image.decode === 'function') {
      image.src = url;
      await image.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        image.addEventListener('load', () => resolve(), { once: true });
        image.addEventListener('error', () => reject(new Error('Image decode failed.')), {
          once: true,
        });
        image.src = url;
      });
    }
    throwIfAborted(signal);
    if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      throw new Error('Image decode produced invalid dimensions.');
    }
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      // The object URL is the only resource owned here.
      close: () => undefined,
    };
  } finally {
    revokeObjectUrl(url);
  }
}

/** Decodes the original File for one encoding pass. */
export const decodeOriginalForEncoding: EncodeSourceDecoder = async (file, signal) => {
  throwIfAborted(signal);
  if (typeof createImageBitmap === 'function') {
    return decodeWithBitmap(file, signal);
  }
  return decodeWithImageElement(file, signal);
};

function canvas2d(
  canvas: OffscreenCanvas | HTMLCanvasElement,
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  return canvas.getContext('2d');
}

/**
 * Real browser canvas encoder. Uses OffscreenCanvas when available and a
 * regular canvas otherwise. The returned Blob is checked by the caller, so a
 * browser that silently falls back to PNG is never allowed to mislabel bytes.
 */
export const canvasWebpEncoder: CanvasEncoder = async ({ source, width, height, quality }) => {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas2d(canvas);
    if (context === null) throw new Error('A 2D canvas context is not available.');
    context.drawImage(source, 0, 0, width, height);
    return canvas.convertToBlob({ type: 'image/webp', quality });
  }

  if (typeof document === 'undefined') {
    throw new Error('Canvas encoding is not available in this environment.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas2d(canvas);
  if (context === null) throw new Error('A 2D canvas context is not available.');
  context.drawImage(source, 0, 0, width, height);

  return new Promise<Blob>((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('Canvas WebP encoding is not available in this browser.'));
      return;
    }
    canvas.toBlob(
      (blob) => {
        if (blob === null) {
          reject(new Error('The browser could not encode this image as WebP.'));
          return;
        }
        resolve(blob);
      },
      'image/webp',
      quality,
    );
  });
};

export interface WebpEncoderDependencies {
  readonly decode?: EncodeSourceDecoder;
  readonly canvasEncode?: CanvasEncoder;
}

/**
 * Builds the browser ImageEncoder. Every call decodes the original File, so
 * passes never compound lossy artifacts. Canvas re-encoding also strips
 * source metadata by construction.
 */
export function createWebpImageEncoder(
  dependencies: WebpEncoderDependencies = {},
): ImageEncoder {
  const decode = dependencies.decode ?? decodeOriginalForEncoding;
  const canvasEncode = dependencies.canvasEncode ?? canvasWebpEncoder;

  return async (file, options): Promise<EncodedImage> => {
    const { signal } = options;
    throwIfAborted(signal);

    const decoded = await decode(file, signal);
    try {
      throwIfAborted(signal);
      const dimensions = targetDimensions(decoded.width, decoded.height, options.maxEdge);
      const blob = await canvasEncode({
        source: decoded.source,
        width: dimensions.width,
        height: dimensions.height,
        quality: options.quality,
      });

      // Canvas encoding cannot be aborted; check immediately after it resolves.
      throwIfAborted(signal);

      if (blob.type !== 'image/webp') {
        throw new Error(
          `This browser encoded the image as ${blob.type || 'an unknown type'} instead of image/webp.`,
        );
      }

      const bytes = new Uint8Array(await blob.arrayBuffer());
      throwIfAborted(signal);

      const structural = validateWebp(bytes);
      if (!structural.ok) {
        throw new Error(`The browser produced invalid WebP bytes (${structural.reason}).`);
      }

      return {
        id: options.id,
        bytes,
        width: dimensions.width,
        height: dimensions.height,
        byteSize: bytes.byteLength,
      };
    } finally {
      decoded.close();
    }
  };
}

/** Production encoder used by the workflow store. */
export const encodeImageFile: ImageEncoder = createWebpImageEncoder();