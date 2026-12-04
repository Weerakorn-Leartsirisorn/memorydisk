import type { ImageEncoder } from '../core/compression';
import {
  AI_MAX_THUMBNAILS,
  createFittingThumbnail,
  thumbnailIdForIndex,
  type PreparedThumbnail,
} from '../core/curation';
import type { MemoryItem } from '../core/disk';
import { encodeImageFile } from './webpEncoder';

export interface PreparedThumbnailSet {
  readonly thumbnails: readonly PreparedThumbnail[];
  /** Selected memories beyond the first 20 that will not be sent. */
  readonly omittedCount: number;
}

/** First 20 selected (or pinned) memories in display order. */
export function memoriesForCuration(memories: readonly MemoryItem[]): {
  readonly included: readonly MemoryItem[];
  readonly omittedCount: number;
} {
  const selected = memories.filter((memory) => memory.selected || memory.pinned);
  return {
    included: selected.slice(0, AI_MAX_THUMBNAILS),
    omittedCount: Math.max(0, selected.length - AI_MAX_THUMBNAILS),
  };
}

/**
 * Builds metadata-free WebP thumbnails locally (no network). The browser
 * encoder redraws each original on a canvas, which strips EXIF/GPS and other
 * metadata; output is <= 512 px and <= 80 KiB. Ids are per-request and
 * never derived from filenames.
 */
export async function prepareCurationThumbnails(
  memories: readonly MemoryItem[],
  options: { readonly signal?: AbortSignal; readonly encoder?: ImageEncoder } = {},
): Promise<PreparedThumbnailSet> {
  const encoder = options.encoder ?? encodeImageFile;
  const { included, omittedCount } = memoriesForCuration(memories);
  const thumbnails: PreparedThumbnail[] = [];
  for (const [index, memory] of included.entries()) {
    const thumbId = thumbnailIdForIndex(index);
    const encoded = await createFittingThumbnail(memory.file, thumbId, encoder, options.signal);
    thumbnails.push({
      thumbId,
      memoryId: memory.id,
      caption: memory.caption,
      bytes: encoded.bytes,
      width: encoded.width,
      height: encoded.height,
    });
  }
  return { thumbnails, omittedCount };
}
