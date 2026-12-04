/** Exact capacity of a MemoryDisk archive. The final Blob.size is authoritative. */
export const MAX_DISK_BYTES = 1_474_560 as const;

/** Historical marketing label for the 3.5-inch floppy. Not the real capacity. */
export const HISTORICAL_CAPACITY_LABEL = '1.44 MB' as const;

/** Version written to every v1 manifest's formatVersion field. */
export const FORMAT_VERSION = 1 as const;

/** The only capacity a v1 manifest may declare. */
export const MANIFEST_CAPACITY_BYTES = MAX_DISK_BYTES;

/** Fixed archive paths defined by the v1 format. */
export const MANIFEST_FILENAME = 'manifest.json' as const;
export const STORY_FILENAME = 'story.md' as const;
export const STORY_PATH = STORY_FILENAME;
export const IMAGE_DIRECTORY = 'images' as const;
export const IMAGE_EXTENSION = '.webp' as const;

/** Character limits (counted in Unicode code points, matching the UI). */
export const TITLE_MIN_LENGTH = 1 as const;
export const TITLE_MAX_LENGTH = 80 as const;
export const DESCRIPTION_MAX_LENGTH = 1000 as const;
export const CAPTION_MAX_LENGTH = 500 as const;
export const STORY_MAX_LENGTH = 8000 as const;

/** Combined UTF-8 byte budget for manifest.json and story.md. */
export const MAX_TOTAL_TEXT_BYTES = 128 * 1024;

/** Largest image edge allowed in a v1 archive (enforced by encoding/import). */
export const MAX_IMAGE_EDGE_PX = 1280 as const;

/** Generated identifiers and paths. User-provided paths are never accepted. */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const SAFE_IMAGE_PATH_PATTERN = /^images\/[A-Za-z0-9][A-Za-z0-9_-]*\.webp$/;
export const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/**
 * Limits used by later tasks. They live here as pure constants so the whole
 * format surface is documented in one place; the features that enforce them
 * are intentionally not part of the core writer.
 */
export const MAX_ARCHIVE_ENTRIES = 53 as const;
export const MAX_IMPORT_EXPANDED_BYTES = 4 * 1024 * 1024;
export const MAX_SOURCE_IMAGES = 50 as const;
export const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCE_AGGREGATE_BYTES = 100 * 1024 * 1024;
export const MAX_SOURCE_MEGAPIXELS = 24 as const;
