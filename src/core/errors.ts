import { MAX_DISK_BYTES } from './constants.js';

/** Stable, machine-readable failure codes for core operations. */
export type MemoryDiskErrorCode =
  | 'invalid-manifest'
  | 'unsupported-format'
  | 'invalid-image'
  | 'invalid-file'
  | 'capacity-exceeded'
  | 'archive-generation-failed';

/** A safe, structured validation issue. Never includes user content. */
export interface ErrorIssue {
  /** Dot-separated location, e.g. "memories.0.path". */
  readonly path: string;
  /** Short reason code, e.g. "too-long" or "unsafe-path". */
  readonly code: string;
  /** Human-readable, content-free explanation. */
  readonly message: string;
}

export interface CapacityDetails {
  readonly actualBytes: number;
  readonly maxBytes: number;
  readonly overBy: number;
}

export type Result<T, E extends MemoryDiskError = MemoryDiskError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

interface MemoryDiskErrorOptions {
  readonly issues?: readonly ErrorIssue[];
  readonly cause?: unknown;
}

/** Base class for expected, typed core failures. */
export class MemoryDiskError extends Error {
  readonly code: MemoryDiskErrorCode;
  readonly issues: readonly ErrorIssue[];

  constructor(code: MemoryDiskErrorCode, message: string, options: MemoryDiskErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.issues = options.issues ?? [];
  }
}

export class InvalidManifestError extends MemoryDiskError {
  constructor(
    issues: readonly ErrorIssue[],
    message = 'The MemoryDisk manifest or text content is invalid.',
  ) {
    super('invalid-manifest', message, { issues });
  }
}

export class UnsupportedFormatError extends MemoryDiskError {
  constructor(message = 'This MemoryDisk format version is not supported.') {
    super('unsupported-format', message);
  }
}

export class InvalidImageError extends MemoryDiskError {
  readonly imageIndex: number;
  readonly reason: string;

  constructor(imageIndex: number, reason: string) {
    super('invalid-image', 'An image is not a valid WebP file.', {
      issues: [
        {
          path: `images.${imageIndex}`,
          code: reason,
          message: 'The image bytes are not a valid WebP container.',
        },
      ],
    });
    this.imageIndex = imageIndex;
    this.reason = reason;
  }
}

export class InvalidFileError extends MemoryDiskError {
  readonly reason: string;

  constructor(reason: string, message = 'The file is not a valid MemoryDisk archive.') {
    super('invalid-file', message, {
      issues: [{ path: 'file', code: reason, message }],
    });
    this.reason = reason;
  }
}

export class CapacityExceededError extends MemoryDiskError implements CapacityDetails {
  readonly actualBytes: number;
  readonly maxBytes: number;
  readonly overBy: number;

  constructor(actualBytes: number, maxBytes: number = MAX_DISK_BYTES) {
    const overBy = actualBytes - maxBytes;
    super('capacity-exceeded', `The archive exceeds its capacity by ${overBy} bytes.`, {
      issues: [
        {
          path: 'archive',
          code: 'capacity-exceeded',
          message: `Actual size is ${actualBytes} bytes; the maximum is ${maxBytes} bytes.`,
        },
      ],
    });
    this.actualBytes = actualBytes;
    this.maxBytes = maxBytes;
    this.overBy = overBy;
  }
}

export class ArchiveGenerationError extends MemoryDiskError {
  constructor(cause?: unknown) {
    super('archive-generation-failed', 'The archive could not be generated.', { cause });
  }
}

/** Convenience factory for a single validation issue. */
export function issue(path: string, code: string, message: string): ErrorIssue {
  return { path, code, message };
}
