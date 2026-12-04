// @vitest-environment node
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { padWebpToSize, TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import {
  COMPRESSION_LADDER,
  compressDraft,
  targetDimensions,
  type CompressionStage,
  type EncodeImageOptions,
  type ImageEncoder,
} from './compression';
import { MAX_DISK_BYTES } from './constants';
import type { DiskDraft, MemoryItem } from './disk';

const CREATED_AT = '2026-11-30T00:00:00.000Z';

function file(name: string, byteLength = 32): File {
  return new File([new Uint8Array(byteLength).fill(7)], name, { type: 'image/jpeg' });
}

function memory(overrides: Partial<MemoryItem> & { id: string; file: File }): MemoryItem {
  return {
    previewUrl: `blob:${overrides.id}`,
    caption: '',
    pinned: false,
    selected: true,
    width: 1600,
    height: 1200,
    format: 'jpeg',
    byteSize: overrides.file.size,
    ...overrides,
  };
}

function draftWith(memories: readonly MemoryItem[]): DiskDraft {
  return {
    id: 'disk-test',
    title: 'Synthetic disk',
    color: '#A58CDA',
    createdAt: CREATED_AT,
    description: 'Compression test',
    story: '# Story\n\nSynthetic.',
    memories,
  };
}

interface EncoderPlan {
  readonly size: (options: EncodeImageOptions, call: number) => number;
  readonly dimensions?: (file: File) => { width: number; height: number };
  readonly onCall?: (file: File, options: EncodeImageOptions, call: number) => void;
}

function plannedEncoder(plan: EncoderPlan): ImageEncoder {
  let call = 0;
  return async (source, options) => {
    call += 1;
    plan.onCall?.(source, options, call);
    const dimensions = plan.dimensions?.(source) ?? { width: 1600, height: 1200 };
    const target = targetDimensions(dimensions.width, dimensions.height, options.maxEdge);
    const byteSize = plan.size(options, call);
    return {
      id: options.id,
      bytes: padWebpToSize(byteSize),
      width: target.width,
      height: target.height,
      byteSize,
    };
  };
}

describe('compression ladder and dimensions', () => {
  it('has exactly the seven required candidates in order', () => {
    expect(COMPRESSION_LADDER).toEqual([
      { index: 0, maxEdge: 1280, quality: 0.8 },
      { index: 1, maxEdge: 1280, quality: 0.7 },
      { index: 2, maxEdge: 1280, quality: 0.6 },
      { index: 3, maxEdge: 1280, quality: 0.5 },
      { index: 4, maxEdge: 960, quality: 0.5 },
      { index: 5, maxEdge: 720, quality: 0.5 },
      { index: 6, maxEdge: 480, quality: 0.5 },
    ]);
  });

  it('computes landscape, portrait, square, and unscaled dimensions', () => {
    expect(targetDimensions(1600, 1200, 1280)).toMatchObject({ width: 1280, height: 960 });
    expect(targetDimensions(1600, 1200, 960)).toMatchObject({ width: 960, height: 720 });
    expect(targetDimensions(1600, 1200, 720)).toMatchObject({ width: 720, height: 540 });
    expect(targetDimensions(1600, 1200, 480)).toMatchObject({ width: 480, height: 360 });

    expect(targetDimensions(1200, 1600, 1280)).toMatchObject({ width: 960, height: 1280 });
    expect(targetDimensions(1000, 1000, 1280)).toMatchObject({
      width: 1000,
      height: 1000,
      scale: 1,
    });
    expect(targetDimensions(100, 50, 1280)).toMatchObject({ width: 100, height: 50, scale: 1 });
  });

  it('uses deterministic rounding and never produces a zero edge', () => {
    expect(targetDimensions(1000, 333, 480)).toMatchObject({ width: 480, height: 160 });
    expect(targetDimensions(3, 1000, 480)).toMatchObject({ width: 1, height: 480 });
    expect(targetDimensions(1, 1, 480)).toMatchObject({ width: 1, height: 1 });
  });

  it('rejects invalid source dimensions', () => {
    expect(() => targetDimensions(0, 10, 480)).toThrow(RangeError);
    expect(() => targetDimensions(10, -1, 480)).toThrow(RangeError);
    expect(() => targetDimensions(10, 10, 0)).toThrow(RangeError);
  });
});

describe('compressDraft', () => {
  it('stops at the first fitting pass, preserving images, order, captions, and pins', async () => {
    const originals = [
      file('one.jpg'),
      file('two.jpg'),
      file('three.jpg'),
    ];
    const draft = draftWith([
      memory({ id: 'memory-a', file: originals[0]!, caption: 'First', pinned: true }),
      memory({ id: 'memory-b', file: originals[1]!, caption: 'Second' }),
      memory({ id: 'memory-c', file: originals[2]!, caption: 'Third' }),
    ]);
    const seen: File[] = [];
    const stages: CompressionStage[] = [];

    const encoder = plannedEncoder({
      size: (options) => {
        if (options.quality === 0.8) return 600_000;
        if (options.quality === 0.7) return 520_000;
        return 400_000;
      },
      onCall: (source) => seen.push(source),
    });

    const result = await compressDraft(draft, {
      encoder,
      onStage: (stage) => stages.push(stage),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Passes 1 and 2 are too large; pass 3 (1280/0.60) fits.
    expect(result.value.pass).toEqual({ index: 2, maxEdge: 1280, quality: 0.6 });
    expect(result.value.passes).toHaveLength(3);
    expect(result.value.passes.map((record) => record.status)).toEqual([
      'capacity-exceeded',
      'capacity-exceeded',
      'success',
    ]);
    expect(result.value.passes[0]?.archiveBytes).toBeGreaterThan(MAX_DISK_BYTES);
    expect(result.value.passes[1]?.archiveBytes).toBeGreaterThan(MAX_DISK_BYTES);
    expect(result.value.passes[2]?.archiveBytes).toBe(result.value.archive.byteSize);

    // All three selected images were encoded from the original Files each pass.
    expect(seen).toHaveLength(9);
    expect(seen.filter((item) => item === originals[0])).toHaveLength(3);
    expect(seen.filter((item) => item === originals[1])).toHaveLength(3);
    expect(seen.filter((item) => item === originals[2])).toHaveLength(3);
    for (const record of result.value.passes) {
      expect(record.images.map((image) => image.id)).toEqual([
        'memory-a',
        'memory-b',
        'memory-c',
      ]);
    }

    expect(result.value.encodedImages.map((image) => image.id)).toEqual([
      'memory-a',
      'memory-b',
      'memory-c',
    ]);
    expect(result.value.archive.manifest.memories.map((entry) => entry.id)).toEqual([
      'memory-a',
      'memory-b',
      'memory-c',
    ]);
    expect(result.value.archive.manifest.memories.map((entry) => entry.caption)).toEqual([
      'First',
      'Second',
      'Third',
    ]);
    expect(result.value.archive.manifest.memories.map((entry) => entry.pinned)).toEqual([
      true,
      false,
      false,
    ]);

    const zip = await JSZip.loadAsync(result.value.archive.bytes);
    expect(Object.keys(zip.files).sort()).toEqual([
      'images/001.webp',
      'images/002.webp',
      'images/003.webp',
      'manifest.json',
      'story.md',
    ]);
    for (const [index, image] of result.value.encodedImages.entries()) {
      const entry = zip.file(`images/${String(index + 1).padStart(3, '0')}.webp`);
      expect(await entry?.async('uint8array')).toEqual(image.bytes);
    }

    expect(stages[0]).toEqual({ type: 'validating' });
    expect(stages).toContainEqual({
      type: 'encoding',
      pass: 1,
      imageIndex: 1,
      imageCount: 3,
    });
    expect(stages).toContainEqual({ type: 'packaging', pass: 1 });
    expect(stages).toContainEqual({ type: 'verifying', pass: 1 });
    expect(stages.at(-1)).toEqual({ type: 'ready' });
  });

  it('runs exactly seven passes and returns no archive when every pass is too large', async () => {
    const draft = draftWith([
      memory({ id: 'memory-big-a', file: file('a.jpg') }),
      memory({ id: 'memory-big-b', file: file('b.jpg') }),
    ]);
    let calls = 0;
    const encoder = plannedEncoder({
      size: () => 1_000_000,
      onCall: () => {
        calls += 1;
      },
    });

    const result = await compressDraft(draft, { encoder });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('capacity-exceeded');
    expect(result.error.passes).toHaveLength(7);
    expect(calls).toBe(14);
    expect(result.error.passes.every((record) => record.status === 'capacity-exceeded')).toBe(
      true,
    );
    expect(result.error.passes.map((record) => record.pass.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6,
    ]);
    for (const record of result.error.passes) {
      expect(record.archiveBytes).toBeGreaterThan(MAX_DISK_BYTES);
      expect(record.images.map((image) => image.id)).toEqual([
        'memory-big-a',
        'memory-big-b',
      ]);
    }
    expect(result.error.smallestArchiveBytes).toBe(
      Math.min(...result.error.passes.map((record) => record.archiveBytes ?? 0)),
    );
    expect(result.error.lastArchiveBytes).toBe(result.error.passes[6]?.archiveBytes);
    expect(result.error.overBy).toBe(
      (result.error.smallestArchiveBytes ?? 0) - MAX_DISK_BYTES,
    );
    expect('value' in result).toBe(false);
  });

  it('rejects invalid encoder output without packaging an archive', async () => {
    const draft = draftWith([memory({ id: 'memory-a', file: file('a.jpg') })]);
    const encoder: ImageEncoder = async (_file, options) => ({
      id: options.id,
      bytes: new Uint8Array([1, 2, 3]),
      width: 1280,
      height: 960,
      byteSize: 3,
    });

    const result = await compressDraft(draft, { encoder });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('invalid-encoder-output');
    expect(result.error.passes).toHaveLength(1);
    expect(result.error.passes[0]?.status).toBe('invalid-output');
    expect(result.error.passes[0]?.archiveBytes).toBeNull();
  });

  it('rejects encoder dimensions that do not match the requested target', async () => {
    const draft = draftWith([memory({ id: 'memory-a', file: file('a.jpg') })]);
    const encoder: ImageEncoder = async (_file, options) => ({
      id: options.id,
      bytes: TINY_WEBP_BYTES,
      width: 10,
      height: 10,
      byteSize: TINY_WEBP_BYTES.byteLength,
    });

    const result = await compressDraft(draft, { encoder });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('invalid-encoder-output');
    expect(result.error.message).toMatch(/expected 1280 × 960/);
  });

  it('cancels between images and never exposes a partial archive', async () => {
    const draft = draftWith([
      memory({ id: 'memory-a', file: file('a.jpg') }),
      memory({ id: 'memory-b', file: file('b.jpg') }),
    ]);
    const controller = new AbortController();
    let calls = 0;
    const encoder: ImageEncoder = async (_file, options) => {
      calls += 1;
      controller.abort();
      const target = targetDimensions(1600, 1200, options.maxEdge);
      return {
        id: options.id,
        bytes: TINY_WEBP_BYTES,
        width: target.width,
        height: target.height,
        byteSize: TINY_WEBP_BYTES.byteLength,
      };
    };

    const result = await compressDraft(draft, { encoder, signal: controller.signal });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('canceled');
    expect(calls).toBe(1);
    expect(result.error.passes).toEqual([]);
  });

  it('writes a notes-only disk with zero images on the first pass', async () => {
    const draft = draftWith([]);
    const result = await compressDraft(draft, {
      encoder: async () => {
        throw new Error('No image should be encoded.');
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pass.index).toBe(0);
    expect(result.value.encodedImages).toEqual([]);
    expect(result.value.archive.entryNames).toEqual(['manifest.json', 'story.md']);
    expect(result.value.archive.manifest.memories).toEqual([]);
    expect(result.value.archive.byteSize).toBeLessThanOrEqual(MAX_DISK_BYTES);
  });

  it('excludes unselected unpinned images and leaves source files unchanged', async () => {
    const sourceFile = file('source.jpg', 64);
    const before = new Uint8Array(await sourceFile.arrayBuffer());
    const draft = draftWith([
      memory({ id: 'memory-keep', file: sourceFile, selected: true }),
      memory({
        id: 'memory-drop',
        file: file('drop.jpg', 64),
        selected: false,
        pinned: false,
      }),
    ]);

    const result = await compressDraft(draft, {
      encoder: plannedEncoder({ size: () => 1024 }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.images.map((image) => image.id)).toEqual(['memory-keep']);
    expect(result.value.archive.manifest.memories.map((entry) => entry.id)).toEqual([
      'memory-keep',
    ]);
    expect(new Uint8Array(await sourceFile.arrayBuffer())).toEqual(before);
  });
});