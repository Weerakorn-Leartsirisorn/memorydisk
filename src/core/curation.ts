/**
 * Shared, pure contract for the optional AI curation request.
 *
 * Imported by both the browser client and the server-only endpoint
 * (`api/curate.ts`). Relative imports carry explicit `.js` extensions so the
 * server import graph also works when compiled file-by-file as native ESM.
 * No React, no network and no secrets live here.
 */
import { z } from 'zod';
import {
  CAPTION_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  STORY_MAX_LENGTH,
  TITLE_MAX_LENGTH,
} from './constants.js';
import type { EncodedImage, ImageEncoder } from './compression';
import { codePointLength } from './text.js';
import { validateWebp } from './webp.js';
import { readWebpDimensions } from './webpDimensions.js';

/** At most this many selected images are sent per request. */
export const AI_MAX_THUMBNAILS = 20 as const;
/** Longest thumbnail edge in pixels. */
export const AI_THUMBNAIL_MAX_EDGE = 512 as const;
/** Largest encoded thumbnail, in bytes (80 KiB). */
export const AI_THUMBNAIL_MAX_BYTES = 80 * 1024;
/** Server-side cap on the whole JSON request body (3 MiB). */
export const AI_REQUEST_MAX_BYTES = 3 * 1024 * 1024;
export const AI_REASON_MAX_LENGTH = 300 as const;
export const AI_GROUP_NOTE_MAX_LENGTH = 300 as const;
export const AI_MAX_GROUPS = 10 as const;
export const AI_MODEL_LABEL_MAX_LENGTH = 200 as const;
export const AI_ERROR_MESSAGE_MAX_LENGTH = 500 as const;
export const AI_LANGUAGE = 'en' as const;

/** Stable per-request thumbnail ids: img-01 .. img-20. Never filenames. */
export const AI_THUMBNAIL_ID_PATTERN = /^img-(0[1-9]|1[0-9]|20)$/;

export function thumbnailIdForIndex(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= AI_MAX_THUMBNAILS) {
    throw new RangeError(`Thumbnail index must be 0..${AI_MAX_THUMBNAILS - 1}.`);
  }
  return `img-${String(index + 1).padStart(2, '0')}`;
}

const MAX_BASE64_LENGTH = Math.ceil(AI_THUMBNAIL_MAX_BYTES / 3) * 4;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function boundedText(max: number, label: string) {
  return z.string().refine((value) => codePointLength(value) <= max, {
    message: `${label} must be at most ${max} characters.`,
  });
}

function findDuplicate(values: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Request (browser -> /api/curate)
// ---------------------------------------------------------------------------

export const CurationThumbnailSchema = z.strictObject({
  id: z.string().regex(AI_THUMBNAIL_ID_PATTERN, 'Unexpected thumbnail id.'),
  mimeType: z.literal('image/webp'),
  width: z.number().int().min(1).max(AI_THUMBNAIL_MAX_EDGE),
  height: z.number().int().min(1).max(AI_THUMBNAIL_MAX_EDGE),
  dataBase64: z.string().min(4).max(MAX_BASE64_LENGTH).regex(BASE64_PATTERN),
  caption: boundedText(CAPTION_MAX_LENGTH, 'Caption').optional(),
});

export const CurationRequestSchema = z
  .strictObject({
    kind: z.literal('curate'),
    version: z.literal(1),
    language: z.literal(AI_LANGUAGE),
    title: boundedText(TITLE_MAX_LENGTH, 'Title').optional(),
    notes: boundedText(DESCRIPTION_MAX_LENGTH, 'Notes').optional(),
    images: z.array(CurationThumbnailSchema).min(1).max(AI_MAX_THUMBNAILS),
  })
  .superRefine((value, ctx) => {
    const duplicate = findDuplicate(value.images.map((image) => image.id));
    if (duplicate !== null) {
      ctx.addIssue({ code: 'custom', message: 'Thumbnail ids must be unique.' });
    }
  });

/** A data-free probe so the client can learn whether AI is enabled. */
export const CurationStatusRequestSchema = z.strictObject({ kind: z.literal('status') });

export const CurateRequestBodySchema = z.discriminatedUnion('kind', [
  CurationStatusRequestSchema,
  CurationRequestSchema,
]);

export type CurationThumbnail = z.infer<typeof CurationThumbnailSchema>;
export type CurationRequest = z.infer<typeof CurationRequestSchema>;
export type CurateRequestBody = z.infer<typeof CurateRequestBodySchema>;

// ---------------------------------------------------------------------------
// Suggestions (model output, validated on server AND client)
// ---------------------------------------------------------------------------

export interface SelectionSuggestion {
  readonly id: string;
  readonly keep: boolean;
  readonly reason: string;
}
export interface SimilarGroupSuggestion {
  readonly ids: readonly string[];
  readonly note: string;
}
export interface CaptionSuggestion {
  readonly id: string;
  readonly caption: string;
}
export interface CurationSuggestions {
  readonly selection: readonly SelectionSuggestion[];
  readonly similarGroups: readonly SimilarGroupSuggestion[];
  readonly captions: readonly CaptionSuggestion[];
  readonly story: string;
}

export function createSuggestionsSchema(knownIds: readonly string[]) {
  const known = new Set(knownIds);
  const idSchema = z.string().refine((id) => known.has(id), {
    message: 'The AI referenced an image that was not sent.',
  });
  const max = Math.max(1, knownIds.length);
  return z
    .strictObject({
      selection: z
        .array(
          z.strictObject({
            id: idSchema,
            keep: z.boolean(),
            reason: boundedText(AI_REASON_MAX_LENGTH, 'Reason'),
          }),
        )
        .max(max),
      similarGroups: z
        .array(
          z.strictObject({
            ids: z.array(idSchema).min(2).max(max),
            note: boundedText(AI_GROUP_NOTE_MAX_LENGTH, 'Group note'),
          }),
        )
        .max(AI_MAX_GROUPS),
      captions: z
        .array(
          z.strictObject({
            id: idSchema,
            caption: boundedText(CAPTION_MAX_LENGTH, 'Caption'),
          }),
        )
        .max(max),
      story: boundedText(STORY_MAX_LENGTH, 'Story'),
    })
    .superRefine((value, ctx) => {
      if (findDuplicate(value.selection.map((item) => item.id)) !== null) {
        ctx.addIssue({ code: 'custom', message: 'Selection suggestions repeat an image.' });
      }
      if (findDuplicate(value.captions.map((item) => item.id)) !== null) {
        ctx.addIssue({ code: 'custom', message: 'Caption suggestions repeat an image.' });
      }
      for (const group of value.similarGroups) {
        if (findDuplicate(group.ids) !== null) {
          ctx.addIssue({ code: 'custom', message: 'A similar-photo group repeats an image.' });
        }
      }
    });
}

export type SuggestionsResult =
  | { readonly ok: true; readonly value: CurationSuggestions }
  | { readonly ok: false; readonly message: string };

/** Strictly validates untrusted model output against the ids actually sent. */
export function parseCurationSuggestions(
  raw: unknown,
  knownIds: readonly string[],
): SuggestionsResult {
  const result = createSuggestionsSchema(knownIds).safeParse(raw);
  if (result.success) return { ok: true, value: result.data };
  const first = result.error.issues[0];
  const where = first !== undefined && first.path.length > 0 ? ` (${first.path.join('.')})` : '';
  return {
    ok: false,
    message: `The AI response did not pass validation${where}: ${first?.message ?? 'invalid shape'}.`,
  };
}

// ---------------------------------------------------------------------------
// Response envelope (/api/curate -> browser)
// ---------------------------------------------------------------------------

export const CURATION_ERROR_KINDS = [
  'disabled',
  'method-not-allowed',
  'unsupported-media-type',
  'payload-too-large',
  'bad-request',
  'forbidden-origin',
  'rate-limited',
  'quota-exceeded',
  'timeout',
  'upstream-error',
  'no-compatible-provider',
  'invalid-ai-response',
] as const;

export type CurationErrorKind = (typeof CURATION_ERROR_KINDS)[number];

export const CurationErrorBodySchema = z.strictObject({
  ok: z.literal(false),
  error: z.strictObject({
    kind: z.enum(CURATION_ERROR_KINDS),
    message: z.string().max(AI_ERROR_MESSAGE_MAX_LENGTH),
    retryAfterSeconds: z.number().int().min(0).max(86_400).optional(),
  }),
});

export const CurationStatusBodySchema = z.strictObject({
  ok: z.literal(true),
  kind: z.literal('status'),
  enabled: z.boolean(),
});

export const CurationSuccessBodySchema = z.strictObject({
  ok: z.literal(true),
  kind: z.literal('suggestions'),
  model: z.string().min(1).max(AI_MODEL_LABEL_MAX_LENGTH),
  /** Validated separately against the ids of this specific request. */
  suggestions: z.unknown(),
});

export type CurationErrorBody = z.infer<typeof CurationErrorBodySchema>;
export type CurationStatusBody = z.infer<typeof CurationStatusBodySchema>;

// ---------------------------------------------------------------------------
// Thumbnail bytes
// ---------------------------------------------------------------------------

/** Ordered candidates for thumbnails; the first that fits 80 KiB wins. */
export const THUMBNAIL_LADDER: readonly { readonly maxEdge: number; readonly quality: number }[] = [
  { maxEdge: 512, quality: 0.8 },
  { maxEdge: 512, quality: 0.7 },
  { maxEdge: 512, quality: 0.6 },
  { maxEdge: 512, quality: 0.5 },
  { maxEdge: 384, quality: 0.5 },
  { maxEdge: 256, quality: 0.5 },
  { maxEdge: 256, quality: 0.3 },
];

export interface FittedThumbnail extends EncodedImage {
  readonly quality: number;
  readonly maxEdge: number;
}

/**
 * Re-encodes one original through the injected WebP encoder (canvas in the
 * browser, which strips EXIF and other metadata) until it fits
 * AI_THUMBNAIL_MAX_BYTES and AI_THUMBNAIL_MAX_EDGE. Throws when no candidate
 * fits; abort errors from the encoder propagate unchanged.
 */
export async function createFittingThumbnail(
  file: File,
  id: string,
  encoder: ImageEncoder,
  signal?: AbortSignal,
): Promise<FittedThumbnail> {
  for (const candidate of THUMBNAIL_LADDER) {
    const encoded = await encoder(file, { id, ...candidate, signal });
    const edge = Math.max(encoded.width, encoded.height);
    if (encoded.byteSize <= AI_THUMBNAIL_MAX_BYTES && edge <= AI_THUMBNAIL_MAX_EDGE) {
      return { ...encoded, ...candidate };
    }
  }
  throw new Error('This image could not be reduced to an 80 KiB thumbnail.');
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

export type ThumbnailCheck = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** Server-side byte check: real WebP, <= 80 KiB, header dimensions match and <= 512px. */
export function checkThumbnailBytes(image: CurationThumbnail): ThumbnailCheck {
  const bytes = base64ToBytes(image.dataBase64);
  if (bytes === null) return { ok: false, message: 'A thumbnail is not valid base64.' };
  if (bytes.byteLength > AI_THUMBNAIL_MAX_BYTES) {
    return { ok: false, message: 'A thumbnail is larger than 80 KiB.' };
  }
  const webp = validateWebp(bytes);
  if (!webp.ok) return { ok: false, message: 'A thumbnail is not a valid WebP image.' };
  const dimensions = readWebpDimensions(bytes, webp.value);
  if (
    dimensions === null ||
    dimensions.width !== image.width ||
    dimensions.height !== image.height ||
    Math.max(dimensions.width, dimensions.height) > AI_THUMBNAIL_MAX_EDGE
  ) {
    return { ok: false, message: 'A thumbnail has unexpected dimensions.' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Building the exact request shown in the consent preview
// ---------------------------------------------------------------------------

export interface PreparedThumbnail {
  readonly thumbId: string;
  readonly memoryId: string;
  readonly caption: string;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface CurationTextSource {
  readonly title: string;
  readonly description: string;
}

/**
 * Builds the exact JSON body that will be transmitted. The consent preview
 * renders from this object, so what the user approves is what is sent.
 * Empty text fields are omitted; with includeText=false no text is sent.
 */
export function buildCurationRequest(
  thumbnails: readonly PreparedThumbnail[],
  text: CurationTextSource,
  includeText: boolean,
): CurationRequest {
  const title = text.title.trim();
  const notes = text.description.trim();
  return {
    kind: 'curate',
    version: 1,
    language: AI_LANGUAGE,
    ...(includeText && title !== '' ? { title } : {}),
    ...(includeText && notes !== '' ? { notes } : {}),
    images: thumbnails.map((thumbnail) => ({
      id: thumbnail.thumbId,
      mimeType: 'image/webp' as const,
      width: thumbnail.width,
      height: thumbnail.height,
      dataBase64: bytesToBase64(thumbnail.bytes),
      ...(includeText && thumbnail.caption.trim() !== ''
        ? { caption: thumbnail.caption.trim() }
        : {}),
    })),
  };
}
