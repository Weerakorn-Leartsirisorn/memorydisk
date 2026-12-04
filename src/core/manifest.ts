import { z } from 'zod';
import {
  CAPTION_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  FORMAT_VERSION,
  HEX_COLOR_PATTERN,
  IMAGE_DIRECTORY,
  IMAGE_EXTENSION,
  MAX_DISK_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  SAFE_ID_PATTERN,
  SAFE_IMAGE_PATH_PATTERN,
  STORY_MAX_LENGTH,
  STORY_PATH,
  TITLE_MAX_LENGTH,
  TITLE_MIN_LENGTH,
} from './constants';
import {
  InvalidManifestError,
  UnsupportedFormatError,
  issue,
  type ErrorIssue,
  type Result,
} from './errors';

/** Number of user-visible code points, matching the existing title helper. */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

const TitleSchema = z.string().superRefine((value, ctx) => {
  const length = codePointLength(value.trim());
  if (length < TITLE_MIN_LENGTH) {
    ctx.addIssue({ code: 'custom', message: 'Title must not be empty.' });
  } else if (length > TITLE_MAX_LENGTH) {
    ctx.addIssue({
      code: 'custom',
      message: `Title must be at most ${TITLE_MAX_LENGTH} characters.`,
    });
  }
});

const DescriptionSchema = z
  .string()
  .refine((value) => codePointLength(value) <= DESCRIPTION_MAX_LENGTH, {
    message: `Description must be at most ${DESCRIPTION_MAX_LENGTH} characters.`,
  });

const CaptionSchema = z
  .string()
  .refine((value) => codePointLength(value) <= CAPTION_MAX_LENGTH, {
    message: `Caption must be at most ${CAPTION_MAX_LENGTH} characters.`,
  });

const SafeIdSchema = z
  .string()
  .regex(SAFE_ID_PATTERN, 'Use a generated identifier containing letters, digits, "-" or "_".');

const SafeImagePathSchema = z
  .string()
  .regex(SAFE_IMAGE_PATH_PATTERN, 'Image path must be a safe images/*.webp path.');

const MemoryEntrySchema = z.strictObject({
  id: SafeIdSchema,
  path: SafeImagePathSchema,
  caption: CaptionSchema,
  byteSize: z.number().int().positive(),
  pinned: z.boolean().optional(),
});

export const ManifestV1Schema = z
  .strictObject({
    formatVersion: z.literal(FORMAT_VERSION),
    id: SafeIdSchema,
    title: TitleSchema,
    description: DescriptionSchema,
    color: z.string().regex(HEX_COLOR_PATTERN, 'Color must be a #RRGGBB hex value.'),
    capacityBytes: z.literal(MAX_DISK_BYTES),
    createdAt: z.iso.datetime({ offset: true }),
    storyPath: z.literal(STORY_PATH),
    memories: z.array(MemoryEntrySchema),
  })
  .superRefine((manifest, ctx) => {
    const seenIds = new Map<string, number>();
    const seenPaths = new Map<string, number>();

    manifest.memories.forEach((memory, index) => {
      if (seenIds.has(memory.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['memories', index, 'id'],
          message: 'Memory ids must be unique.',
        });
      } else {
        seenIds.set(memory.id, index);
      }

      if (seenPaths.has(memory.path)) {
        ctx.addIssue({
          code: 'custom',
          path: ['memories', index, 'path'],
          message: 'Memory paths must be unique.',
        });
      } else {
        seenPaths.set(memory.path, index);
      }
    });
  });

export type MemoryEntryV1 = z.infer<typeof MemoryEntrySchema>;
export type ManifestV1 = z.infer<typeof ManifestV1Schema>;

export type ManifestResult = Result<ManifestV1, InvalidManifestError | UnsupportedFormatError>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIssues(error: z.ZodError): ErrorIssue[] {
  return error.issues.map((zodIssue) => {
    const path =
      zodIssue.path.length > 0 ? zodIssue.path.map((part) => String(part)).join('.') : '(root)';

    // Avoid echoing imported key names or values in errors.
    if (zodIssue.code === 'unrecognized_keys') {
      return issue(path, 'unrecognized_keys', 'Unknown field.');
    }

    return issue(path, zodIssue.code, zodIssue.message);
  });
}

/** Validates an already-parsed manifest value. */
export function parseManifest(input: unknown): ManifestResult {
  if (
    isRecord(input) &&
    typeof input.formatVersion === 'number' &&
    input.formatVersion !== FORMAT_VERSION
  ) {
    return { ok: false, error: new UnsupportedFormatError() };
  }

  const parsed = ManifestV1Schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: new InvalidManifestError(toIssues(parsed.error)) };
  }
  return { ok: true, value: parsed.data };
}

/** Alias that reads naturally at call sites. */
export const validateManifest = parseManifest;

/** Parses JSON text and validates it as a v1 manifest. */
export function parseManifestJson(json: string): ManifestResult {
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    return {
      ok: false,
      error: new InvalidManifestError([
        issue('(root)', 'invalid-json', 'Manifest is not valid JSON.'),
      ]),
    };
  }
  return parseManifest(input);
}

/** Story is a separate file; validate its character limit before packaging. */
export function validateStory(story: string): Result<string, InvalidManifestError> {
  if (codePointLength(story) > STORY_MAX_LENGTH) {
    return {
      ok: false,
      error: new InvalidManifestError([
        issue('story.md', 'too-long', `Story must be at most ${STORY_MAX_LENGTH} characters.`),
      ]),
    };
  }
  return { ok: true, value: story };
}

export interface TextBudget {
  readonly manifestBytes: number;
  readonly storyBytes: number;
  readonly totalBytes: number;
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

/**
 * Enforces the combined manifest.json + story.md UTF-8 byte budget.
 * The manifest length is measured from its actual serialized JSON.
 */
export function validateTextBudget(
  manifest: ManifestV1,
  story: string,
): Result<TextBudget, InvalidManifestError> {
  const manifestBytes = utf8ByteLength(JSON.stringify(manifest));
  const storyBytes = utf8ByteLength(story);
  const totalBytes = manifestBytes + storyBytes;

  if (totalBytes > MAX_TOTAL_TEXT_BYTES) {
    return {
      ok: false,
      error: new InvalidManifestError([
        issue(
          'manifest.json',
          'text-budget-exceeded',
          `Manifest and story must fit in ${MAX_TOTAL_TEXT_BYTES} UTF-8 bytes.`,
        ),
      ]),
    };
  }

  return { ok: true, value: { manifestBytes, storyBytes, totalBytes } };
}

/** Validates the story and the combined text budget in one step. */
export function validateStoryAndTextBudget(
  manifest: ManifestV1,
  story: string,
): Result<TextBudget, InvalidManifestError> {
  const storyResult = validateStory(story);
  if (!storyResult.ok) return storyResult;
  return validateTextBudget(manifest, story);
}

/** Generated image path for a zero-based display order index. */
export function imagePathForIndex(index: number): string {
  const sequence = String(index + 1).padStart(3, '0');
  return `${IMAGE_DIRECTORY}/${sequence}${IMAGE_EXTENSION}`;
}
