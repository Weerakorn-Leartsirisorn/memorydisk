import { MAX_DISK_BYTES } from '../core/constants';
import { InvalidFileError, InvalidImageError, type MemoryDiskError, type Result } from '../core/errors';
import { readMemoryDisk, type ReadMemoryDiskValue } from '../core/reader';

/** A fully validated archive plus the exact bytes that were validated. */
export interface VerifiedArchive extends ReadMemoryDiskValue {
  readonly bytes: Uint8Array;
}

export type ImageProbe = (
  bytes: Uint8Array,
) => Promise<{ readonly width: number; readonly height: number }>;

/** Decodes an image in the browser and reports its real dimensions. */
export const probeImageInBrowser: ImageProbe = async (bytes) => {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('This browser cannot decode images.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/webp' }));
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
};

export interface ReadArchiveOptions {
  readonly probe?: ImageProbe;
}

/**
 * Validates an archive Blob/File: size guard first, then the bounded core
 * reader, then a real browser decode of every image that must match the
 * dimensions found in the WebP header.
 */
export async function readArchiveBlob(
  blob: Blob,
  options: ReadArchiveOptions = {},
): Promise<Result<VerifiedArchive, MemoryDiskError>> {
  if (blob.size > MAX_DISK_BYTES) {
    return {
      ok: false,
      error: new InvalidFileError(
        'too-large',
        `The file is larger than the ${MAX_DISK_BYTES}-byte MemoryDisk limit.`,
      ),
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await blob.arrayBuffer());
  } catch {
    return {
      ok: false,
      error: new InvalidFileError('unreadable', 'The file could not be read.'),
    };
  }

  const read = await readMemoryDisk(bytes);
  if (!read.ok) return read;

  const probe = options.probe ?? probeImageInBrowser;
  for (const [index, image] of read.value.images.entries()) {
    try {
      const decoded = await probe(image.bytes);
      if (decoded.width !== image.width || decoded.height !== image.height) {
        return { ok: false, error: new InvalidImageError(index, 'dimension-mismatch') };
      }
    } catch {
      return { ok: false, error: new InvalidImageError(index, 'undecodable') };
    }
  }

  return { ok: true, value: { ...read.value, bytes } };
}

/** Human-readable reason for any reader failure. Never echoes archive content. */
export function describeReadError(error: MemoryDiskError): string {
  if (error.code === 'invalid-image') {
    const reason = error instanceof InvalidImageError ? error.reason : '';
    const index = error instanceof InvalidImageError ? error.imageIndex + 1 : 0;
    if (reason === 'undecodable') return `Image ${index} could not be decoded by this browser.`;
    if (reason === 'dimension-mismatch') return `Image ${index} does not match its declared size.`;
    return `Image ${index} is not a valid WebP image.`;
  }
  if (error.code === 'invalid-manifest') {
    const first = error.issues[0];
    return first === undefined
      ? 'The MemoryDisk manifest is invalid.'
      : `The MemoryDisk manifest is invalid: ${first.message}`;
  }
  return error.message;
}
