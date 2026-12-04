/** Exact capacity of a MemoryDisk archive. The final Blob.size is authoritative. */
export const MAX_DISK_BYTES = 1_474_560 as const;

/** Historical marketing label for the 3.5-inch floppy. Not the real capacity. */
export const HISTORICAL_CAPACITY_LABEL = '1.44 MB' as const;

export const TITLE_MIN_LENGTH = 1 as const;
export const TITLE_MAX_LENGTH = 80 as const;
