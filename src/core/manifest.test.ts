// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  CAPTION_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  MAX_DISK_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  STORY_MAX_LENGTH,
} from './constants';
import {
  codePointLength,
  imagePathForIndex,
  parseManifest,
  parseManifestJson,
  utf8ByteLength,
  validateStory,
  validateStoryAndTextBudget,
  validateTextBudget,
  type ManifestV1,
} from './manifest';

function validManifest(): ManifestV1 {
  return {
    formatVersion: 1,
    id: 'disk-001',
    title: 'Summer 2026',
    description: 'A summer worth remembering.',
    color: '#A58CDA',
    capacityBytes: MAX_DISK_BYTES,
    createdAt: '2026-11-30T00:00:00.000Z',
    storyPath: 'story.md',
    memories: [
      { id: '001', path: 'images/001.webp', caption: 'First day.', byteSize: 1234, pinned: true },
      { id: '002', path: 'images/002.webp', caption: 'The walk home.', byteSize: 5678 },
    ],
  };
}

function expectInvalid(input: unknown): void {
  const result = parseManifest(input);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.code).toBe('invalid-manifest');
}

describe('parseManifest', () => {
  it('accepts a valid v1 manifest', () => {
    const result = parseManifest(validManifest());
    expect(result).toEqual({ ok: true, value: validManifest() });
  });

  it('treats a non-1 formatVersion as unsupported-format', () => {
    const result = parseManifest({ ...validManifest(), formatVersion: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unsupported-format');
  });

  it('rejects a non-numeric formatVersion as invalid-manifest', () => {
    expectInvalid({ ...validManifest(), formatVersion: '1' });
  });

  it('rejects a capacityBytes mismatch', () => {
    expectInvalid({ ...validManifest(), capacityBytes: 1_474_559 });
  });

  it('rejects empty, whitespace-only and over-long titles', () => {
    expectInvalid({ ...validManifest(), title: '' });
    expectInvalid({ ...validManifest(), title: '   ' });
    expectInvalid({ ...validManifest(), title: 'a'.repeat(81) });
  });

  it('rejects bad colors', () => {
    for (const color of ['red', '#FFF', '#GG0000', 'A58CDA', '#A58CDA00']) {
      expectInvalid({ ...validManifest(), color });
    }
  });

  it('rejects invalid ISO timestamps', () => {
    for (const createdAt of ['not-a-date', '2026-01-01', '2026-13-01T00:00:00Z']) {
      expectInvalid({ ...validManifest(), createdAt });
    }
  });

  it('rejects unsafe story paths', () => {
    for (const storyPath of ['story.txt', '/story.md', '../story.md', 'images/story.md']) {
      expectInvalid({ ...validManifest(), storyPath });
    }
  });

  it('rejects unsafe memory paths', () => {
    const unsafePaths = [
      '../001.webp',
      '/images/001.webp',
      'images\\001.webp',
      'images/001.png',
      'other/001.webp',
      'images/../001.webp',
      'images/.hidden.webp',
      'images/001.webp?x=1',
    ];
    for (const path of unsafePaths) {
      const manifest = validManifest();
      manifest.memories[0] = { ...manifest.memories[0]!, path };
      expectInvalid(manifest);
    }
  });

  it('rejects duplicate memory ids and paths', () => {
    const duplicateIds = validManifest();
    duplicateIds.memories[1] = { ...duplicateIds.memories[1]!, id: '001' };
    const idResult = parseManifest(duplicateIds);
    expect(idResult.ok).toBe(false);
    if (!idResult.ok) {
      expect(idResult.error.code).toBe('invalid-manifest');
      expect(idResult.error.issues).toContainEqual(
        expect.objectContaining({ path: 'memories.1.id', code: 'custom' }),
      );
    }

    const duplicatePaths = validManifest();
    duplicatePaths.memories[1] = { ...duplicatePaths.memories[1]!, path: 'images/001.webp' };
    const pathResult = parseManifest(duplicatePaths);
    expect(pathResult.ok).toBe(false);
    if (!pathResult.ok) {
      expect(pathResult.error.issues).toContainEqual(
        expect.objectContaining({ path: 'memories.1.path', code: 'custom' }),
      );
    }
  });

  it('rejects invalid byte sizes', () => {
    for (const byteSize of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
      const manifest = validManifest();
      manifest.memories[0] = { ...manifest.memories[0]!, byteSize };
      expectInvalid(manifest);
    }
  });

  it('rejects unknown keys at every level without echoing them', () => {
    const root = { ...validManifest(), extra: 'secret' };
    const rootResult = parseManifest(root);
    expect(rootResult.ok).toBe(false);
    if (!rootResult.ok) {
      expect(rootResult.error.code).toBe('invalid-manifest');
      expect(rootResult.error.issues).toContainEqual({
        path: '(root)',
        code: 'unrecognized_keys',
        message: 'Unknown field.',
      });
      expect(JSON.stringify(rootResult.error.issues)).not.toContain('secret');
    }

    const memory = validManifest();
    (memory.memories[0] as Record<string, unknown>).extra = true;
    expectInvalid(memory);
  });

  it('enforces description and caption character limits by code point', () => {
    const longDescription = validManifest();
    longDescription.description = '😀'.repeat(DESCRIPTION_MAX_LENGTH + 1);
    expectInvalid(longDescription);

    const validDescription = validManifest();
    validDescription.description = '😀'.repeat(DESCRIPTION_MAX_LENGTH);
    expect(parseManifest(validDescription).ok).toBe(true);

    const longCaption = validManifest();
    longCaption.memories[0] = {
      ...longCaption.memories[0]!,
      caption: '😀'.repeat(CAPTION_MAX_LENGTH + 1),
    };
    expectInvalid(longCaption);

    const validCaption = validManifest();
    validCaption.memories[0] = {
      ...validCaption.memories[0]!,
      caption: '😀'.repeat(CAPTION_MAX_LENGTH),
    };
    expect(parseManifest(validCaption).ok).toBe(true);
  });

  it('parses JSON text and reports malformed JSON safely', () => {
    const json = JSON.stringify(validManifest());
    expect(parseManifestJson(json)).toEqual({ ok: true, value: validManifest() });

    const malformed = parseManifestJson('{ not json');
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.code).toBe('invalid-manifest');
      expect(malformed.error.issues).toContainEqual(
        expect.objectContaining({ code: 'invalid-json' }),
      );
    }
  });
});

describe('text limits', () => {
  it('accepts 8000 story characters and rejects 8001', () => {
    expect(validateStory('a'.repeat(STORY_MAX_LENGTH)).ok).toBe(true);
    const result = validateStory('a'.repeat(STORY_MAX_LENGTH + 1));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ path: 'story.md', code: 'too-long' }),
      );
    }
  });

  it('counts UTF-8 bytes rather than UTF-16 code units', () => {
    expect(utf8ByteLength('hello')).toBe(5);
    expect(utf8ByteLength('ไทย')).toBe(9);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('😀')).toBeGreaterThan('😀'.length);
    expect(codePointLength('😀')).toBe(1);
  });

  it('rejects manifest plus story over 128 KiB even when each field is valid', () => {
    const manifest = validManifest();
    manifest.description = '😀'.repeat(DESCRIPTION_MAX_LENGTH);
    manifest.memories = Array.from({ length: 50 }, (_, index) => ({
      id: `memory-${String(index).padStart(3, '0')}`,
      path: `images/${String(index + 1).padStart(3, '0')}.webp`,
      caption: '😀'.repeat(CAPTION_MAX_LENGTH),
      byteSize: 1000,
    }));
    const story = '😀'.repeat(STORY_MAX_LENGTH);

    expect(parseManifest(manifest).ok).toBe(true);
    expect(validateStory(story).ok).toBe(true);

    const result = validateStoryAndTextBudget(manifest, story);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid-manifest');
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ code: 'text-budget-exceeded' }),
      );
    }

    const measured = validateTextBudget(manifest, '');
    expect(measured.ok).toBe(true);
    if (measured.ok) {
      expect(measured.value.manifestBytes).toBeGreaterThan(MAX_TOTAL_TEXT_BYTES - 40000);
      expect(measured.value.totalBytes).toBe(
        measured.value.manifestBytes + measured.value.storyBytes,
      );
    }
  });

  it('measures the serialized manifest and story exactly', () => {
    const manifest = validManifest();
    const story = 'Hello 😀';
    const result = validateTextBudget(manifest, story);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.manifestBytes).toBe(utf8ByteLength(JSON.stringify(manifest)));
    expect(result.value.storyBytes).toBe(utf8ByteLength(story));
    expect(result.value.totalBytes).toBe(
      result.value.manifestBytes + result.value.storyBytes,
    );
  });
});

describe('imagePathForIndex', () => {
  it('generates safe ordered paths', () => {
    expect(imagePathForIndex(0)).toBe('images/001.webp');
    expect(imagePathForIndex(9)).toBe('images/010.webp');
    expect(imagePathForIndex(49)).toBe('images/050.webp');
  });
});
