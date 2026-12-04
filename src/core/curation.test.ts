import { describe, expect, it } from 'vitest';
import { padWebpToSize, TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import type { ImageEncoder } from './compression';
import {
  AI_THUMBNAIL_MAX_BYTES,
  AI_THUMBNAIL_MAX_EDGE,
  base64ToBytes,
  buildCurationRequest,
  bytesToBase64,
  checkThumbnailBytes,
  createFittingThumbnail,
  CurateRequestBodySchema,
  parseCurationSuggestions,
  thumbnailIdForIndex,
  type CurationRequest,
} from './curation';

const TINY_B64 = bytesToBase64(TINY_WEBP_BYTES);

function image(id: string, extra: Record<string, unknown> = {}) {
  return { id, mimeType: 'image/webp', width: 1, height: 1, dataBase64: TINY_B64, ...extra };
}

function request(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'curate',
    version: 1,
    language: 'en',
    title: 'Summer',
    notes: 'Beach trip',
    images: [image('img-01', { caption: 'Sunrise' }), image('img-02')],
    ...extra,
  };
}

const IDS = ['img-01', 'img-02'];

function suggestions(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    selection: [
      { id: 'img-01', keep: true, reason: 'Clear and bright.' },
      { id: 'img-02', keep: false, reason: 'Near-duplicate of img-01.' },
    ],
    similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Same moment.' }],
    captions: [{ id: 'img-01', caption: 'Morning light.' }],
    story: 'A bright morning.',
    ...extra,
  };
}

describe('curation request schema', () => {
  it('accepts a valid curate request and the data-free status probe', () => {
    expect(CurateRequestBodySchema.safeParse(request()).success).toBe(true);
    expect(CurateRequestBodySchema.safeParse({ kind: 'status' }).success).toBe(true);
  });

  it('rejects extra fields, duplicate ids, filename-like ids, too many images and oversize text', () => {
    expect(CurateRequestBodySchema.safeParse(request({ apiKey: 'x' })).success).toBe(false);
    expect(CurateRequestBodySchema.safeParse({ kind: 'status', extra: 1 }).success).toBe(false);
    expect(
      CurateRequestBodySchema.safeParse(request({ images: [image('img-01'), image('img-01')] }))
        .success,
    ).toBe(false);
    expect(
      CurateRequestBodySchema.safeParse(request({ images: [image('IMG_1234.jpg')] })).success,
    ).toBe(false);
    const many = Array.from({ length: 21 }, (_, index) => image(`img-${index + 1}`));
    expect(CurateRequestBodySchema.safeParse(request({ images: many })).success).toBe(false);
    expect(CurateRequestBodySchema.safeParse(request({ notes: 'x'.repeat(1001) })).success).toBe(
      false,
    );
    expect(
      CurateRequestBodySchema.safeParse(request({ images: [image('img-01', { width: 513 })] }))
        .success,
    ).toBe(false);
    expect(
      CurateRequestBodySchema.safeParse(
        request({ images: [image('img-01', { dataBase64: 'A'.repeat(120_000) })] }),
      ).success,
    ).toBe(false);
  });

  it('generates stable img-NN ids', () => {
    expect(thumbnailIdForIndex(0)).toBe('img-01');
    expect(thumbnailIdForIndex(19)).toBe('img-20');
    expect(() => thumbnailIdForIndex(20)).toThrow(RangeError);
  });
});

describe('curation suggestions schema', () => {
  it('accepts valid suggestions', () => {
    const result = parseCurationSuggestions(suggestions(), IDS);
    expect(result.ok).toBe(true);
  });

  it('rejects unknown ids in selection, captions and groups', () => {
    for (const bad of [
      suggestions({ selection: [{ id: 'img-03', keep: true, reason: 'x' }] }),
      suggestions({ captions: [{ id: 'img-09', caption: 'x' }] }),
      suggestions({ similarGroups: [{ ids: ['img-01', 'img-07'], note: '' }] }),
    ]) {
      const result = parseCurationSuggestions(bad, IDS);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toMatch(/validation/);
    }
  });

  it('rejects duplicates, extra fields, oversize strings and missing fields', () => {
    const cases = [
      suggestions({
        selection: [
          { id: 'img-01', keep: true, reason: 'a' },
          { id: 'img-01', keep: false, reason: 'b' },
        ],
      }),
      suggestions({
        captions: [
          { id: 'img-01', caption: 'a' },
          { id: 'img-01', caption: 'b' },
        ],
      }),
      suggestions({ similarGroups: [{ ids: ['img-01', 'img-01'], note: '' }] }),
      suggestions({ html: '<script>' }),
      suggestions({ selection: [{ id: 'img-01', keep: true, reason: 'a', score: 1 }] }),
      suggestions({ story: 'x'.repeat(8001) }),
      suggestions({ captions: [{ id: 'img-01', caption: 'x'.repeat(501) }] }),
      suggestions({ selection: [{ id: 'img-01', keep: true, reason: 'x'.repeat(301) }] }),
      { selection: [], similarGroups: [], captions: [] },
      null,
      'not json object',
    ];
    for (const bad of cases) expect(parseCurationSuggestions(bad, IDS).ok).toBe(false);
  });
});

describe('thumbnail constraints', () => {
  it('walks the ladder until the thumbnail fits 80 KiB and 512 px', async () => {
    const calls: { maxEdge: number; quality: number }[] = [];
    const encoder: ImageEncoder = async (_file, options) => {
      calls.push({ maxEdge: options.maxEdge, quality: options.quality });
      const byteSize = options.quality >= 0.6 ? AI_THUMBNAIL_MAX_BYTES + 2 : 40_000;
      return {
        id: options.id,
        bytes: new Uint8Array(byteSize),
        width: options.maxEdge,
        height: Math.round(options.maxEdge * 0.75),
        byteSize,
      };
    };
    const result = await createFittingThumbnail(new File(['x'], 'a.png'), 'img-01', encoder);
    expect(calls.map((call) => call.quality)).toEqual([0.8, 0.7, 0.6, 0.5]);
    expect(result.byteSize).toBeLessThanOrEqual(AI_THUMBNAIL_MAX_BYTES);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(AI_THUMBNAIL_MAX_EDGE);
    expect(calls.every((call) => call.maxEdge <= AI_THUMBNAIL_MAX_EDGE)).toBe(true);
  });

  it('throws when nothing fits', async () => {
    const encoder: ImageEncoder = async (_file, options) => ({
      id: options.id,
      bytes: new Uint8Array(1),
      width: 1,
      height: 1,
      byteSize: AI_THUMBNAIL_MAX_BYTES + 1,
    });
    await expect(
      createFittingThumbnail(new File(['x'], 'a.png'), 'img-01', encoder),
    ).rejects.toThrow(/80 KiB/);
  });

  it('server byte check accepts a real WebP and rejects mismatched, oversize or non-WebP data', () => {
    const valid = image('img-01') as CurationRequest['images'][number];
    expect(checkThumbnailBytes(valid)).toEqual({ ok: true });
    expect(checkThumbnailBytes({ ...valid, width: 2 }).ok).toBe(false);
    expect(
      checkThumbnailBytes({ ...valid, dataBase64: bytesToBase64(padWebpToSize(82_000)) }).ok,
    ).toBe(false);
    expect(
      checkThumbnailBytes({ ...valid, dataBase64: bytesToBase64(new Uint8Array(64).fill(7)) }).ok,
    ).toBe(false);
  });

  it('round-trips base64', () => {
    expect(base64ToBytes(bytesToBase64(TINY_WEBP_BYTES))).toEqual(TINY_WEBP_BYTES);
  });
});

describe('buildCurationRequest', () => {
  const thumbnails = [
    { thumbId: 'img-01', memoryId: 'memory-a', caption: ' Sunrise ', bytes: TINY_WEBP_BYTES, width: 1, height: 1 },
    { thumbId: 'img-02', memoryId: 'memory-b', caption: '', bytes: TINY_WEBP_BYTES, width: 1, height: 1 },
  ];

  it('includes only non-empty approved text and never memory ids or filenames', () => {
    const built = buildCurationRequest(thumbnails, { title: 'Summer', description: '' }, true);
    expect(CurateRequestBodySchema.safeParse(built).success).toBe(true);
    expect(built.title).toBe('Summer');
    expect(built.notes).toBeUndefined();
    expect(built.images[0]?.caption).toBe('Sunrise');
    expect(built.images[1]?.caption).toBeUndefined();
    expect(JSON.stringify(built)).not.toContain('memory-a');
  });

  it('sends no text at all when text is excluded', () => {
    const built = buildCurationRequest(thumbnails, { title: 'Summer', description: 'Notes' }, false);
    expect(built.title).toBeUndefined();
    expect(built.notes).toBeUndefined();
    expect(built.images.every((item) => item.caption === undefined)).toBe(true);
  });
});
