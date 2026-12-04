import { MAX_DISK_BYTES } from './constants';
import type { DiskDraft } from './disk';
import { CapacityExceededError, InvalidImageError } from './errors';
import { validateWebp } from './webp';
import { writeMemoryDisk, type WrittenArchive } from './writer';

/** One candidate in the bounded compression ladder. */
export interface CompressionPass {
  /** Zero-based position in COMPRESSION_LADDER. */
  readonly index: number;
  /** Longest allowed output edge in pixels. Never upscales. */
  readonly maxEdge: number;
  /** WebP quality in the inclusive 0..1 range. */
  readonly quality: number;
}

/**
 * The seven candidates, in the exact order required by the format design.
 * Each pass starts again from the original source File.
 */
export const COMPRESSION_LADDER: readonly CompressionPass[] = [
  { index: 0, maxEdge: 1280, quality: 0.8 },
  { index: 1, maxEdge: 1280, quality: 0.7 },
  { index: 2, maxEdge: 1280, quality: 0.6 },
  { index: 3, maxEdge: 1280, quality: 0.5 },
  { index: 4, maxEdge: 960, quality: 0.5 },
  { index: 5, maxEdge: 720, quality: 0.5 },
  { index: 6, maxEdge: 480, quality: 0.5 },
];

export interface EncodedImage {
  readonly id: string;
  /** Encoded WebP bytes. Never mutated by the compression core. */
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
}

export interface EncodeImageOptions {
  /** Stable memory id the encoder must echo back. */
  readonly id: string;
  readonly maxEdge: number;
  readonly quality: number;
  readonly signal?: AbortSignal;
}

/** Injectable encoder. The browser implementation lives in src/adapters. */
export type ImageEncoder = (
  file: File,
  options: EncodeImageOptions,
) => Promise<EncodedImage>;

export interface CompressionSourceImage {
  readonly id: string;
  readonly file: File;
  readonly caption: string;
  readonly pinned: boolean;
  /** Decoded source dimensions captured during import. */
  readonly width: number;
  readonly height: number;
}

/** Draft-derived input. Array order is the archive display order. */
export interface CompressionSource {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly color: string;
  readonly createdAt: string;
  readonly story: string;
  readonly images: readonly CompressionSourceImage[];
}

/** Includes every selected or pinned memory; nothing is dropped to fit. */
export function compressionSourceFromDraft(draft: DiskDraft): CompressionSource {
  return {
    id: draft.id,
    title: draft.title,
    description: draft.description,
    color: draft.color,
    createdAt: draft.createdAt,
    story: draft.story,
    images: draft.memories
      .filter((memory) => memory.selected || memory.pinned)
      .map((memory) => ({
        id: memory.id,
        file: memory.file,
        caption: memory.caption,
        pinned: memory.pinned,
        width: memory.width,
        height: memory.height,
      })),
  };
}

export interface TargetDimensions {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/**
 * Deterministic output dimensions for a max-edge constraint. Never upscales,
 * preserves the source aspect ratio as closely as integer rounding allows,
 * and always returns at least 1 pixel per edge.
 */
export function targetDimensions(
  width: number,
  height: number,
  maxEdge: number,
): TargetDimensions {
  if (!Number.isSafeInteger(width) || width <= 0) {
    throw new RangeError(`Source width must be a positive integer; received ${width}.`);
  }
  if (!Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError(`Source height must be a positive integer; received ${height}.`);
  }
  if (!Number.isSafeInteger(maxEdge) || maxEdge <= 0) {
    throw new RangeError(`maxEdge must be a positive integer; received ${maxEdge}.`);
  }

  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

export type CompressionStage =
  | { readonly type: 'validating' }
  | {
      readonly type: 'encoding';
      /** One-based pass number shown to the user. */
      readonly pass: number;
      /** One-based index of the image currently being encoded. */
      readonly imageIndex: number;
      readonly imageCount: number;
    }
  | { readonly type: 'packaging'; readonly pass: number }
  | { readonly type: 'verifying'; readonly pass: number }
  | { readonly type: 'ready' }
  | { readonly type: 'error' }
  | { readonly type: 'canceled' };

export interface CompressedImageInfo {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
}

export type CompressionPassStatus =
  | 'success'
  | 'capacity-exceeded'
  | 'invalid-output'
  | 'write-failed';

/** Real measurements for one completed or failed packaging pass. */
export interface CompressionPassRecord {
  readonly pass: CompressionPass;
  readonly status: CompressionPassStatus;
  /** Actual archive Blob size, or null when no archive could be measured. */
  readonly archiveBytes: number | null;
  readonly overBy: number | null;
  /** Sum of encoded image bytes for this pass. */
  readonly encodedImageBytes: number;
  readonly images: readonly CompressedImageInfo[];
}

export interface CompressionSuccess {
  readonly archive: WrittenArchive;
  /** The first pass that fit. */
  readonly pass: CompressionPass;
  readonly passes: readonly CompressionPassRecord[];
  /** Final-pass encoded bytes, in display order. */
  readonly encodedImages: readonly EncodedImage[];
  readonly source: CompressionSource;
  readonly originalSelectedBytes: number;
}

export type CompressionFailureReason =
  | 'capacity-exceeded'
  | 'canceled'
  | 'invalid-encoder-output'
  | 'encode-failed'
  | 'write-failed';

export interface CompressionFailure {
  readonly reason: CompressionFailureReason;
  readonly message: string;
  readonly passes: readonly CompressionPassRecord[];
  /** Smallest actual archive measured across all capacity-failing passes. */
  readonly smallestArchiveBytes: number | null;
  /** Actual archive size from the final attempted pass. */
  readonly lastArchiveBytes: number | null;
  /** smallestArchiveBytes - MAX_DISK_BYTES when capacity failed. */
  readonly overBy: number | null;
  readonly cause?: unknown;
}

export type CompressionResult =
  | { readonly ok: true; readonly value: CompressionSuccess }
  | { readonly ok: false; readonly error: CompressionFailure };

export interface CompressOptions {
  readonly encoder: ImageEncoder;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: CompressionStage) => void;
  readonly onPass?: (record: CompressionPassRecord) => void;
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Writing was canceled.', 'AbortError');
  }
  const error = new Error('Writing was canceled.');
  error.name = 'AbortError';
  return error;
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return (
    signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
  );
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (isAborted(signal)) throw abortError();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'The image could not be encoded.';
}

function invalidOutput(
  passes: readonly CompressionPassRecord[],
  message: string,
): CompressionResult {
  return {
    ok: false,
    error: {
      reason: 'invalid-encoder-output',
      message,
      passes,
      smallestArchiveBytes: null,
      lastArchiveBytes: null,
      overBy: null,
    },
  };
}

function canceled(passes: readonly CompressionPassRecord[]): CompressionResult {
  return {
    ok: false,
    error: {
      reason: 'canceled',
      message: 'Writing was canceled. No new archive was produced.',
      passes,
      smallestArchiveBytes: null,
      lastArchiveBytes: null,
      overBy: null,
    },
  };
}

function validateEncodedImage(
  encoded: EncodedImage,
  source: CompressionSourceImage,
  expected: TargetDimensions,
): string | null {
  if (encoded.id !== source.id) {
    return `The encoder returned id "${encoded.id}" for a different image.`;
  }
  if (!(encoded.bytes instanceof Uint8Array) || encoded.bytes.byteLength === 0) {
    return 'The encoder returned empty image bytes.';
  }
  if (encoded.byteSize !== encoded.bytes.byteLength) {
    return 'The encoder reported a byte size that does not match its bytes.';
  }
  if (encoded.width !== expected.width || encoded.height !== expected.height) {
    return `The encoder returned ${encoded.width} × ${encoded.height}; expected ${expected.width} × ${expected.height}.`;
  }
  const webp = validateWebp(encoded.bytes);
  if (!webp.ok) {
    return `The encoder output is not a valid WebP image (${webp.reason}).`;
  }
  return null;
}

/**
 * Runs the bounded ladder. Every pass re-encodes from the original Files,
 * packages with the real Task 2 writer, and measures the actual archive.
 * Stops at the first pass that fits. Never removes a selected/pinned image.
 */
export async function compressSource(
  source: CompressionSource,
  options: CompressOptions,
): Promise<CompressionResult> {
  const passes: CompressionPassRecord[] = [];
  const originalSelectedBytes = source.images.reduce((sum, image) => sum + image.file.size, 0);
  let smallestArchiveBytes: number | null = null;
  let lastArchiveBytes: number | null = null;

  options.onStage?.({ type: 'validating' });

  try {
    throwIfAborted(options.signal);
    for (const image of source.images) {
      if (!Number.isSafeInteger(image.width) || image.width <= 0) {
        throw new RangeError('A selected image has invalid source dimensions.');
      }
      if (!Number.isSafeInteger(image.height) || image.height <= 0) {
        throw new RangeError('A selected image has invalid source dimensions.');
      }
    }
  } catch (error) {
    if (isAbort(error, options.signal)) {
      options.onStage?.({ type: 'canceled' });
      return canceled(passes);
    }
    options.onStage?.({ type: 'error' });
    return {
      ok: false,
      error: {
        reason: 'write-failed',
        message: messageOf(error),
        passes,
        smallestArchiveBytes: null,
        lastArchiveBytes: null,
        overBy: null,
        cause: error,
      },
    };
  }

  for (const pass of COMPRESSION_LADDER) {
    if (isAborted(options.signal)) {
      options.onStage?.({ type: 'canceled' });
      return canceled(passes);
    }

    const encodedImages: EncodedImage[] = [];
    const imageInfos: CompressedImageInfo[] = [];

    for (let index = 0; index < source.images.length; index += 1) {
      const sourceImage = source.images[index];
      if (sourceImage === undefined) continue;

      options.onStage?.({
        type: 'encoding',
        pass: pass.index + 1,
        imageIndex: index + 1,
        imageCount: source.images.length,
      });

      let encoded: EncodedImage;
      try {
        encoded = await options.encoder(sourceImage.file, {
          id: sourceImage.id,
          maxEdge: pass.maxEdge,
          quality: pass.quality,
          signal: options.signal,
        });
      } catch (error) {
        if (isAbort(error, options.signal)) {
          options.onStage?.({ type: 'canceled' });
          return canceled(passes);
        }
        options.onStage?.({ type: 'error' });
        return {
          ok: false,
          error: {
            reason: 'encode-failed',
            message: messageOf(error),
            passes,
            smallestArchiveBytes,
            lastArchiveBytes,
            overBy:
              smallestArchiveBytes === null ? null : smallestArchiveBytes - MAX_DISK_BYTES,
            cause: error,
          },
        };
      }

      if (isAborted(options.signal)) {
        options.onStage?.({ type: 'canceled' });
        return canceled(passes);
      }

      const expected = targetDimensions(sourceImage.width, sourceImage.height, pass.maxEdge);
      const invalidReason = validateEncodedImage(encoded, sourceImage, expected);
      if (invalidReason !== null) {
        const record: CompressionPassRecord = {
          pass,
          status: 'invalid-output',
          archiveBytes: null,
          overBy: null,
          encodedImageBytes: encodedImages.reduce((sum, image) => sum + image.byteSize, 0),
          images: imageInfos,
        };
        passes.push(record);
        options.onPass?.(record);
        options.onStage?.({ type: 'error' });
        return invalidOutput(passes, invalidReason);
      }

      encodedImages.push(encoded);
      imageInfos.push({
        id: encoded.id,
        width: encoded.width,
        height: encoded.height,
        byteSize: encoded.byteSize,
      });
    }

    options.onStage?.({ type: 'packaging', pass: pass.index + 1 });

    let writeResult;
    try {
      writeResult = await writeMemoryDisk({
        id: source.id,
        title: source.title,
        description: source.description,
        color: source.color,
        createdAt: source.createdAt,
        story: source.story,
        images: source.images.map((image, index) => {
          const encoded = encodedImages[index];
          if (encoded === undefined) {
            throw new Error('An encoded image is missing from the pass.');
          }
          return {
            id: image.id,
            bytes: encoded.bytes,
            caption: image.caption,
            pinned: image.pinned,
          };
        }),
      });
    } catch (error) {
      options.onStage?.({ type: 'error' });
      return {
        ok: false,
        error: {
          reason: 'write-failed',
          message: messageOf(error),
          passes,
          smallestArchiveBytes,
          lastArchiveBytes,
          overBy:
            smallestArchiveBytes === null ? null : smallestArchiveBytes - MAX_DISK_BYTES,
          cause: error,
        },
      };
    }

    if (isAborted(options.signal)) {
      options.onStage?.({ type: 'canceled' });
      return canceled(passes);
    }

    options.onStage?.({ type: 'verifying', pass: pass.index + 1 });

    const encodedImageBytes = encodedImages.reduce((sum, image) => sum + image.byteSize, 0);

    if (writeResult.ok) {
      const archive = writeResult.value;
      // The real writer is authoritative. Re-verify before exposing a result.
      if (
        archive.byteSize !== archive.bytes.byteLength ||
        archive.blob.size !== archive.byteSize ||
        archive.byteSize > MAX_DISK_BYTES
      ) {
        options.onStage?.({ type: 'error' });
        return {
          ok: false,
          error: {
            reason: 'write-failed',
            message: 'The archive failed final size verification.',
            passes,
            smallestArchiveBytes,
            lastArchiveBytes,
            overBy:
              smallestArchiveBytes === null ? null : smallestArchiveBytes - MAX_DISK_BYTES,
          },
        };
      }

      const record: CompressionPassRecord = {
        pass,
        status: 'success',
        archiveBytes: archive.byteSize,
        overBy: 0,
        encodedImageBytes,
        images: imageInfos,
      };
      passes.push(record);
      options.onPass?.(record);
      options.onStage?.({ type: 'ready' });

      return {
        ok: true,
        value: {
          archive,
          pass,
          passes,
          encodedImages,
          source,
          originalSelectedBytes,
        },
      };
    }

    if (writeResult.error instanceof CapacityExceededError) {
      const { actualBytes, overBy } = writeResult.error;
      lastArchiveBytes = actualBytes;
      smallestArchiveBytes =
        smallestArchiveBytes === null ? actualBytes : Math.min(smallestArchiveBytes, actualBytes);

      const record: CompressionPassRecord = {
        pass,
        status: 'capacity-exceeded',
        archiveBytes: actualBytes,
        overBy,
        encodedImageBytes,
        images: imageInfos,
      };
      passes.push(record);
      options.onPass?.(record);
      continue;
    }

    if (writeResult.error instanceof InvalidImageError) {
      const record: CompressionPassRecord = {
        pass,
        status: 'invalid-output',
        archiveBytes: null,
        overBy: null,
        encodedImageBytes,
        images: imageInfos,
      };
      passes.push(record);
      options.onPass?.(record);
      options.onStage?.({ type: 'error' });
      return invalidOutput(passes, writeResult.error.message);
    }

    options.onStage?.({ type: 'error' });
    return {
      ok: false,
      error: {
        reason: 'write-failed',
        message: writeResult.error.message,
        passes,
        smallestArchiveBytes,
        lastArchiveBytes,
        overBy:
          smallestArchiveBytes === null ? null : smallestArchiveBytes - MAX_DISK_BYTES,
        cause: writeResult.error,
      },
    };
  }

  options.onStage?.({ type: 'error' });
  const smallest = smallestArchiveBytes ?? 0;
  return {
    ok: false,
    error: {
      reason: 'capacity-exceeded',
      message: `All ${COMPRESSION_LADDER.length} compression passes exceeded the ${MAX_DISK_BYTES}-byte capacity. The smallest archive was ${smallest} bytes.`,
      passes,
      smallestArchiveBytes: smallest,
      lastArchiveBytes,
      overBy: smallest - MAX_DISK_BYTES,
    },
  };
}

/** Convenience entry point used by the store and UI. */
export async function compressDraft(
  draft: DiskDraft,
  options: CompressOptions,
): Promise<CompressionResult> {
  return compressSource(compressionSourceFromDraft(draft), options);
}