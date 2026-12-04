import type { ImageFormat } from '../core/disk';
import { validateSourceMetadata, type DecodedImage, type ImageDecoder } from '../core/importer';
import { createObjectUrl, revokeObjectUrl } from './objectUrls';

/** JPEG/PNG/WebP signature sniffing so mislabeled non-supported bytes are rejected. */
export function detectImageSignature(header: Uint8Array): ImageFormat | null {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'jpeg';
  }

  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (header.length >= pngSignature.length && pngSignature.every((byte, i) => header[i] === byte)) {
    return 'png';
  }

  const isRiff =
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46;
  const isWebp =
    header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50;
  if (isRiff && isWebp) return 'webp';

  return null;
}

function abortError(): Error {
  return new DOMException('The import was canceled.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}

async function readHeader(file: File): Promise<Uint8Array> {
  const buffer = await file.slice(0, 16).arrayBuffer();
  return new Uint8Array(buffer);
}

function decodeWithBitmap(file: File, signal: AbortSignal | undefined): Promise<DecodedImage> {
  const bitmapPromise = createImageBitmap(file).then((bitmap) => {
    if (signal?.aborted === true) {
      bitmap.close();
      throw abortError();
    }
    return {
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  });
  return bitmapPromise;
}

function decodeWithImageElement(
  file: File,
  signal: AbortSignal | undefined,
): Promise<DecodedImage> {
  const url = createObjectUrl(file);
  const image = new Image();

  const decode = async (): Promise<DecodedImage> => {
    try {
      throwIfAborted(signal);
      if (typeof image.decode === 'function') {
        image.src = url;
        await image.decode();
      } else {
        const loaded = new Promise<void>((resolve, reject) => {
          image.addEventListener('load', () => resolve(), { once: true });
          image.addEventListener('error', () => reject(new Error('Image decode failed.')), {
            once: true,
          });
        });
        image.src = url;
        await loaded;
      }
      throwIfAborted(signal);
      if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        throw new Error('Image decode produced invalid dimensions.');
      }
      return { width: image.naturalWidth, height: image.naturalHeight };
    } finally {
      // The preview, if accepted later, gets its own object URL.
      revokeObjectUrl(url);
    }
  };

  return decode();
}

/**
 * Real browser decoder used by the workflow. It verifies the supported byte
 * signature, decodes through createImageBitmap when available, and falls back
 * to an object URL plus Image.decode(). Object URLs are always released.
 */
export const decodeImageFile: ImageDecoder = async (file, signal) => {
  throwIfAborted(signal);

  const metadata = validateSourceMetadata(file);
  if (!metadata.ok) throw new Error(metadata.reason);

  const signature = detectImageSignature(await readHeader(file));
  throwIfAborted(signal);
  if (signature === null || signature !== metadata.format) {
    throw new Error('The file bytes are not a supported JPEG, PNG, or WebP image.');
  }

  if (typeof createImageBitmap === 'function') {
    return decodeWithBitmap(file, signal);
  }
  return decodeWithImageElement(file, signal);
};
