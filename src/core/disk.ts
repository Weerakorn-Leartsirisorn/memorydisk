import { TITLE_MAX_LENGTH, TITLE_MIN_LENGTH } from './constants';

export interface DiskColor {
  readonly id: string;
  readonly name: string;
  /** Hex value stored in the manifest as the shell color. */
  readonly hex: string;
}

export const DISK_COLORS: readonly DiskColor[] = [
  { id: 'bondi', name: 'Bondi Blue', hex: '#69BEC8' },
  { id: 'grape', name: 'Grape Purple', hex: '#A58CDA' },
  { id: 'strawberry', name: 'Strawberry Pink', hex: '#E88CA5' },
  { id: 'lime', name: 'Lime Green', hex: '#9ED36A' },
];

export const DEFAULT_DISK_COLOR: string = DISK_COLORS[0]?.hex ?? '#69BEC8';

export type TitleError = 'empty' | 'too-long';

export type TitleResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: TitleError };

/** Number of user-visible code points (so an emoji counts as one character). */
export function titleLength(title: string): number {
  return Array.from(title).length;
}

/** Validates a disk title: 1 to 80 characters after trimming surrounding whitespace. */
export function validateTitle(raw: string): TitleResult {
  const value = raw.trim();
  const length = titleLength(value);
  if (length < TITLE_MIN_LENGTH) return { ok: false, error: 'empty' };
  if (length > TITLE_MAX_LENGTH) return { ok: false, error: 'too-long' };
  return { ok: true, value };
}

export function titleErrorMessage(error: TitleError): string {
  return error === 'empty'
    ? `Enter a title (${TITLE_MIN_LENGTH} to ${TITLE_MAX_LENGTH} characters).`
    : `Title is too long. Use at most ${TITLE_MAX_LENGTH} characters.`;
}

export type ImageFormat = 'jpeg' | 'png' | 'webp';

/** A source image retained in the session draft. The original File is never modified. */
export interface MemoryItem {
  readonly id: string;
  readonly file: File;
  /** Object URL owned by the draft and revoked on removal/replacement. */
  readonly previewUrl: string;
  readonly caption: string;
  readonly pinned: boolean;
  readonly selected: boolean;
  /** Actual decoded dimensions. */
  readonly width: number;
  readonly height: number;
  readonly format: ImageFormat;
  readonly byteSize: number;
}

/** Session-only draft. Nothing is saved until a later task adds persistence. */
export interface DiskDraft {
  readonly id: string;
  readonly title: string;
  readonly color: string;
  /** ISO 8601 creation timestamp. */
  readonly createdAt: string;
  readonly description: string;
  readonly story: string;
  /** Display order is array order. */
  readonly memories: readonly MemoryItem[];
}

export interface DraftEnvironment {
  readonly id: string;
  readonly now: Date;
}

export type DraftResult =
  | { readonly ok: true; readonly draft: DiskDraft }
  | { readonly ok: false; readonly error: TitleError };

export function createDiskDraft(title: string, color: string, env: DraftEnvironment): DraftResult {
  const result = validateTitle(title);
  if (!result.ok) return result;
  return {
    ok: true,
    draft: {
      id: env.id,
      title: result.value,
      color,
      createdAt: env.now.toISOString(),
      description: '',
      story: '',
      memories: [],
    },
  };
}

const bytesFormatter = new Intl.NumberFormat('en-US');

/** Exact byte count with thousands separators, e.g. 1,474,560. */
export function formatByteCount(bytes: number): string {
  return bytesFormatter.format(bytes);
}
