import JSZip from 'jszip';
import { checkCapacity } from './capacity';
import {
  FORMAT_VERSION,
  MANIFEST_CAPACITY_BYTES,
  MANIFEST_FILENAME,
  STORY_FILENAME,
  STORY_PATH,
} from './constants';
import {
  ArchiveGenerationError,
  InvalidImageError,
  type MemoryDiskError,
  type Result,
} from './errors';
import {
  imagePathForIndex,
  parseManifest,
  validateStoryAndTextBudget,
  type ManifestV1,
} from './manifest';
import { validateWebp } from './webp';

export interface WriterImage {
  readonly id: string;
  /** Encoded image bytes. The writer never mutates them. */
  readonly bytes: Uint8Array;
  readonly caption: string;
  readonly pinned?: boolean;
}

export interface WriterInput {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly color: string;
  /** ISO 8601 timestamp; also used as the deterministic ZIP entry date. */
  readonly createdAt: string;
  readonly story: string;
  /** Display order is array order. */
  readonly images: readonly WriterImage[];
}

export interface WrittenArchive {
  readonly bytes: Uint8Array;
  readonly blob: Blob;
  /** Authoritative final archive size, measured from the real Blob. */
  readonly byteSize: number;
  readonly manifest: ManifestV1;
  readonly entryNames: readonly string[];
}

export type WriteResult = Result<WrittenArchive, MemoryDiskError>;

const textEncoder = new TextEncoder();
const ZIP_MIME_TYPE = 'application/zip';

/** Builds a manifest using generated paths and actual image byte lengths. */
export function buildManifest(input: WriterInput): ManifestV1 {
  return {
    formatVersion: FORMAT_VERSION,
    id: input.id,
    title: input.title.trim(),
    description: input.description,
    color: input.color,
    capacityBytes: MANIFEST_CAPACITY_BYTES,
    createdAt: input.createdAt,
    storyPath: STORY_PATH,
    memories: input.images.map((image, index) => {
      const memory: {
        id: string;
        path: string;
        caption: string;
        byteSize: number;
        pinned?: boolean;
      } = {
        id: image.id,
        path: imagePathForIndex(index),
        caption: image.caption,
        byteSize: image.bytes.byteLength,
      };
      if (image.pinned !== undefined) memory.pinned = image.pinned;
      return memory;
    }),
  };
}

export function serializeManifest(manifest: ManifestV1): Uint8Array {
  return textEncoder.encode(JSON.stringify(manifest));
}

/**
 * Converts an ISO timestamp into a deterministic ZIP date. ZIP stores local
 * date/time fields with two-second resolution and a limited year range, so
 * the value is clamped to the representable range.
 */
function zipEntryDate(iso: string): Date {
  const parsed = new Date(iso);
  const minUtc = Date.UTC(1980, 0, 1, 0, 0, 0);
  const maxUtc = Date.UTC(2107, 11, 31, 23, 59, 58);
  const clamped = Math.min(Math.max(parsed.getTime(), minUtc), maxUtc);
  const utc = new Date(clamped);
  return new Date(
    utc.getUTCFullYear(),
    utc.getUTCMonth(),
    utc.getUTCDate(),
    utc.getUTCHours(),
    utc.getUTCMinutes(),
    utc.getUTCSeconds(),
  );
}

function validateImages(images: readonly WriterImage[]): Result<true, InvalidImageError> {
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (image === undefined) continue;
    const result = validateWebp(image.bytes);
    if (!result.ok) {
      return { ok: false, error: new InvalidImageError(index, result.reason) };
    }
  }
  return { ok: true, value: true };
}

/**
 * Encodes and packages a complete MemoryDisk archive. The final Blob.size is
 * measured and must fit the exact capacity; an oversized archive is never
 * returned.
 */
export async function writeMemoryDisk(input: WriterInput): Promise<WriteResult> {
  const imagesResult = validateImages(input.images);
  if (!imagesResult.ok) return imagesResult;

  const manifest = buildManifest(input);
  const manifestResult = parseManifest(manifest);
  if (!manifestResult.ok) return manifestResult;

  const textResult = validateStoryAndTextBudget(manifestResult.value, input.story);
  if (!textResult.ok) return textResult;

  const entryDate = zipEntryDate(input.createdAt);
  const zip = new JSZip();
  const entryNames = [
    MANIFEST_FILENAME,
    STORY_FILENAME,
    ...manifestResult.value.memories.map((memory) => memory.path),
  ];

  try {
    const manifestBytes = serializeManifest(manifestResult.value);
    const storyBytes = textEncoder.encode(input.story);

    zip.file(MANIFEST_FILENAME, manifestBytes, {
      binary: true,
      compression: 'STORE',
      date: entryDate,
      createFolders: false,
    });
    zip.file(STORY_FILENAME, storyBytes, {
      binary: true,
      compression: 'STORE',
      date: entryDate,
      createFolders: false,
    });

    input.images.forEach((image, index) => {
      const path = manifestResult.value.memories[index]?.path;
      if (path === undefined) return;
      zip.file(path, image.bytes, {
        binary: true,
        compression: 'STORE',
        date: entryDate,
        createFolders: false,
      });
    });

    const generated = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const bytes = new Uint8Array(generated.byteLength);
    bytes.set(generated);
    const blob = new Blob([bytes], { type: ZIP_MIME_TYPE });

    const capacity = checkCapacity(blob.size);
    if (!capacity.ok) return { ok: false, error: capacity.error };

    return {
      ok: true,
      value: {
        bytes,
        blob,
        byteSize: blob.size,
        manifest: manifestResult.value,
        entryNames,
      },
    };
  } catch (cause) {
    return { ok: false, error: new ArchiveGenerationError(cause) };
  }
}
