import {
  CAPTION_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  MAX_SOURCE_AGGREGATE_BYTES,
  MAX_SOURCE_IMAGE_BYTES,
  MAX_SOURCE_IMAGES,
  MAX_SOURCE_MEGAPIXELS,
  STORY_MAX_LENGTH,
} from './constants';
import type { DiskDraft, ImageFormat, MemoryItem } from './disk';
import { fitsCodePointLimit } from './text';

/** Decoder result owned by the caller; release bitmap memory via close(). */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly close?: () => void;
}

/** Browser decoding adapter contract. The core never decodes images itself. */
export type ImageDecoder = (file: File, signal?: AbortSignal) => Promise<DecodedImage>;

export type ImportRejectCode =
  | 'unsupported-type'
  | 'empty-file'
  | 'file-too-large'
  | 'count-limit'
  | 'aggregate-limit'
  | 'decode-failed'
  | 'too-many-pixels'
  | 'preview-failed';

export interface ImportRejection {
  readonly fileName: string;
  readonly code: ImportRejectCode;
  readonly reason: string;
}

export interface ImportProgress {
  /** 1-based index of the file currently being checked. */
  readonly index: number;
  readonly total: number;
  readonly fileName: string;
  readonly phase: 'checking' | 'decoding';
}

export interface ImportBatchOptions {
  /** Items already committed to the draft; they are never changed or removed. */
  readonly existing: readonly MemoryItem[];
  readonly decoder: ImageDecoder;
  readonly createPreviewUrl: (file: File) => string;
  readonly revokePreviewUrl: (url: string) => void;
  readonly createId?: () => string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: ImportProgress) => void;
}

export interface ImportBatchResult {
  /** Empty when the batch was canceled; previews are cleaned up on cancel. */
  readonly accepted: MemoryItem[];
  readonly rejected: ImportRejection[];
  readonly canceled: boolean;
}

export interface DraftTotals {
  readonly count: number;
  readonly byteSize: number;
  readonly selectedCount: number;
  readonly selectedByteSize: number;
}

export const MAX_SOURCE_PIXELS = MAX_SOURCE_MEGAPIXELS * 1_000_000;

const MIME_FORMATS: Readonly<Record<string, ImageFormat>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EXTENSION_FORMATS: Readonly<Record<string, ImageFormat>> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
};

const FORMAT_EXTENSIONS: Readonly<Record<ImageFormat, readonly string[]>> = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  webp: ['webp'],
};

function extensionOf(fileName: string): string | null {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

export type SourceMetadataResult =
  | { readonly ok: true; readonly format: ImageFormat }
  | { readonly ok: false; readonly code: ImportRejectCode; readonly reason: string };

/**
 * Cheap checks that need no decoding. MIME is authoritative when present;
 * extension is used when MIME is empty. A conflicting or unsupported
 * extension is rejected rather than trusting a possibly mislabeled file.
 */
export function validateSourceMetadata(
  file: Pick<File, 'name' | 'type' | 'size'>,
): SourceMetadataResult {
  if (file.size === 0) {
    return { ok: false, code: 'empty-file', reason: 'The file is empty.' };
  }
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    return {
      ok: false,
      code: 'file-too-large',
      reason: 'The file is larger than 20 MiB.',
    };
  }

  const extension = extensionOf(file.name);
  const mime = file.type.trim().toLowerCase();

  if (mime !== '') {
    const mimeFormat = MIME_FORMATS[mime];
    if (mimeFormat === undefined) {
      return {
        ok: false,
        code: 'unsupported-type',
        reason: 'Only JPEG, PNG, and WebP images are supported.',
      };
    }
    if (extension !== null && !FORMAT_EXTENSIONS[mimeFormat].includes(extension)) {
      return {
        ok: false,
        code: 'unsupported-type',
        reason: 'The file extension does not match a supported JPEG, PNG, or WebP image.',
      };
    }
    return { ok: true, format: mimeFormat };
  }

  const extensionFormat = extension === null ? undefined : EXTENSION_FORMATS[extension];
  if (extensionFormat === undefined) {
    return {
      ok: false,
      code: 'unsupported-type',
      reason: 'Only JPEG, PNG, and WebP images are supported.',
    };
  }
  return { ok: true, format: extensionFormat };
}

/** Sum of source bytes and selection state for a draft. */
export function draftTotals(
  draft: Pick<DiskDraft, 'memories'> | null | undefined,
): DraftTotals {
  const memories = draft?.memories ?? [];
  let byteSize = 0;
  let selectedCount = 0;
  let selectedByteSize = 0;
  for (const memory of memories) {
    byteSize += memory.byteSize;
    if (memory.selected) {
      selectedCount += 1;
      selectedByteSize += memory.byteSize;
    }
  }
  return { count: memories.length, byteSize, selectedCount, selectedByteSize };
}

export function validateDescription(value: string): boolean {
  return fitsCodePointLimit(value, DESCRIPTION_MAX_LENGTH);
}

export function validateCaption(value: string): boolean {
  return fitsCodePointLimit(value, CAPTION_MAX_LENGTH);
}

export function validateDraftStory(value: string): boolean {
  return fitsCodePointLimit(value, STORY_MAX_LENGTH);
}

let fallbackIdCounter = 0;

/** Generated, path-safe memory id; callers can inject deterministic ids. */
export function createMemoryId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return `memory-${cryptoApi.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `memory-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The import was canceled.', 'AbortError');
  }
  const error = new Error('The import was canceled.');
  error.name = 'AbortError';
  return error;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return (
    isSignalAborted(signal) ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/**
 * Resolves with the decoder result, or rejects as soon as cancellation is
 * requested. The underlying decode is still observed; a late result is
 * closed so bitmap memory cannot leak after the UI has moved on.
 */
async function decodeWithCancellation(
  decoder: ImageDecoder,
  file: File,
  signal: AbortSignal | undefined,
): Promise<DecodedImage> {
  if (signal?.aborted === true) throw abortError();

  let onAbort: (() => void) | undefined;
  const decodePromise = Promise.resolve(decoder(file, signal)).then((result) => {
    if (signal?.aborted === true) {
      result.close?.();
      throw abortError();
    }
    return result;
  });

  if (signal === undefined) return decodePromise;

  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([decodePromise, abortPromise]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
}

function isValidDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function quotaRejection(
  fileName: string,
  code: 'count-limit' | 'aggregate-limit',
): ImportRejection {
  return {
    fileName,
    code,
    reason:
      code === 'count-limit'
        ? `A draft can hold at most ${MAX_SOURCE_IMAGES} source images.`
        : 'Adding this image would exceed the 100 MiB aggregate source limit.',
  };
}

/**
 * Validates and decodes a batch sequentially. Rejected files never consume
 * quota, and a later smaller file can still be accepted after a large one is
 * refused. Nothing is committed to the draft here; the caller merges the
 * returned accepted items. Cancellation discards this batch's previews.
 */
export async function importImageBatch(
  files: readonly File[],
  options: ImportBatchOptions,
): Promise<ImportBatchResult> {
  const accepted: MemoryItem[] = [];
  const rejected: ImportRejection[] = [];
  const createId = options.createId ?? createMemoryId;

  let count = options.existing.length;
  let aggregateBytes = options.existing.reduce((sum, item) => sum + item.byteSize, 0);
  let canceled = false;

  const discardAcceptedPreviews = () => {
    for (const item of accepted) options.revokePreviewUrl(item.previewUrl);
    accepted.length = 0;
  };

  const cancel = (): ImportBatchResult => {
    canceled = true;
    discardAcceptedPreviews();
    return { accepted: [], rejected, canceled };
  };

  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (file === undefined) continue;
      if (isSignalAborted(options.signal)) return cancel();

      options.onProgress?.({
        index: index + 1,
        total: files.length,
        fileName: file.name,
        phase: 'checking',
      });

      const metadata = validateSourceMetadata(file);
      if (!metadata.ok) {
        rejected.push({ fileName: file.name, code: metadata.code, reason: metadata.reason });
        continue;
      }

      if (count >= MAX_SOURCE_IMAGES) {
        rejected.push(quotaRejection(file.name, 'count-limit'));
        continue;
      }
      if (aggregateBytes + file.size > MAX_SOURCE_AGGREGATE_BYTES) {
        rejected.push(quotaRejection(file.name, 'aggregate-limit'));
        continue;
      }

      options.onProgress?.({
        index: index + 1,
        total: files.length,
        fileName: file.name,
        phase: 'decoding',
      });

      let decoded: DecodedImage;
      try {
        decoded = await decodeWithCancellation(options.decoder, file, options.signal);
      } catch (error) {
        if (isAbort(error, options.signal)) return cancel();
        rejected.push({
          fileName: file.name,
          code: 'decode-failed',
          reason: 'The image could not be decoded. Choose a valid JPEG, PNG, or WebP file.',
        });
        continue;
      }

      const { width, height } = decoded;
      decoded.close?.();

      if (!isValidDimension(width) || !isValidDimension(height)) {
        rejected.push({
          fileName: file.name,
          code: 'decode-failed',
          reason: 'The image has invalid dimensions.',
        });
        continue;
      }

      if (width * height > MAX_SOURCE_PIXELS) {
        rejected.push({
          fileName: file.name,
          code: 'too-many-pixels',
          reason: 'The image exceeds the 24 megapixel (24,000,000 pixel) limit.',
        });
        continue;
      }

      if (isSignalAborted(options.signal)) return cancel();

      let previewUrl: string;
      try {
        previewUrl = options.createPreviewUrl(file);
      } catch {
        rejected.push({
          fileName: file.name,
          code: 'preview-failed',
          reason: 'A preview could not be created for this image.',
        });
        continue;
      }

      accepted.push({
        id: createId(),
        file,
        previewUrl,
        caption: '',
        pinned: false,
        selected: true,
        width,
        height,
        format: metadata.format,
        byteSize: file.size,
      });
      count += 1;
      aggregateBytes += file.size;
    }

    if (isSignalAborted(options.signal)) return cancel();
    return { accepted, rejected, canceled };
  } catch (error) {
    if (isAbort(error, options.signal)) return cancel();
    discardAcceptedPreviews();
    throw error;
  }
}

export interface AcceptedFit {
  readonly accepted: MemoryItem[];
  readonly rejected: ImportRejection[];
}

/**
 * Re-checks quotas when a draft changed while decoding was in flight.
 * Existing items always win; accepted batch items that no longer fit are
 * rejected and their preview URLs are released by the caller.
 */
export function fitAcceptedToDraft(
  existing: readonly MemoryItem[],
  incoming: readonly MemoryItem[],
): AcceptedFit {
  const accepted: MemoryItem[] = [];
  const rejected: ImportRejection[] = [];
  let count = existing.length;
  let aggregateBytes = existing.reduce((sum, item) => sum + item.byteSize, 0);

  for (const item of incoming) {
    if (count >= MAX_SOURCE_IMAGES) {
      rejected.push(quotaRejection(item.file.name, 'count-limit'));
      continue;
    }
    if (aggregateBytes + item.byteSize > MAX_SOURCE_AGGREGATE_BYTES) {
      rejected.push(quotaRejection(item.file.name, 'aggregate-limit'));
      continue;
    }
    accepted.push(item);
    count += 1;
    aggregateBytes += item.byteSize;
  }

  return { accepted, rejected };
}
