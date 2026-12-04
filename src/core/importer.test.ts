import { describe, expect, it, vi } from 'vitest';
import { MAX_SOURCE_AGGREGATE_BYTES, MAX_SOURCE_IMAGE_BYTES } from './constants';
import type { MemoryItem } from './disk';
import {
  draftTotals,
  importImageBatch,
  validateCaption,
  validateDescription,
  validateDraftStory,
  validateSourceMetadata,
  type DecodedImage,
  type ImageDecoder,
  type ImportBatchOptions,
} from './importer';

function fakeFile(name: string, size: number, type: string): File {
  // Quota/decode tests use a decoder double; no real bytes are needed.
  return { name, size, type } as File;
}

function memoryItem(overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: 'memory-existing',
    file: fakeFile('existing.jpg', 100, 'image/jpeg'),
    previewUrl: 'blob:existing',
    caption: '',
    pinned: false,
    selected: true,
    width: 10,
    height: 10,
    format: 'jpeg',
    byteSize: 100,
    ...overrides,
  };
}

function options(overrides: Partial<ImportBatchOptions> = {}): ImportBatchOptions {
  let previewId = 0;
  let itemId = 0;
  return {
    existing: [],
    decoder: async () => ({ width: 100, height: 100 }),
    createPreviewUrl: (file) => {
      previewId += 1;
      return `blob:${file.name}-${previewId}`;
    },
    revokePreviewUrl: vi.fn(),
    createId: () => {
      itemId += 1;
      return `memory-test-${itemId}`;
    },
    ...overrides,
  };
}

describe('validateSourceMetadata', () => {
  it('accepts JPEG, PNG, and WebP by MIME type and by extension fallback', () => {
    expect(validateSourceMetadata(fakeFile('a.jpg', 10, 'image/jpeg'))).toEqual({
      ok: true,
      format: 'jpeg',
    });
    expect(validateSourceMetadata(fakeFile('a.jpeg', 10, ''))).toEqual({
      ok: true,
      format: 'jpeg',
    });
    expect(validateSourceMetadata(fakeFile('b.png', 10, ''))).toEqual({
      ok: true,
      format: 'png',
    });
    expect(validateSourceMetadata(fakeFile('c.webp', 10, 'image/webp'))).toEqual({
      ok: true,
      format: 'webp',
    });
  });

  it('rejects GIF, SVG, empty, and oversized files', () => {
    expect(validateSourceMetadata(fakeFile('a.gif', 10, 'image/gif')).ok).toBe(false);
    expect(validateSourceMetadata(fakeFile('a.svg', 10, 'image/svg+xml')).ok).toBe(false);
    expect(validateSourceMetadata(fakeFile('a.gif', 10, '')).ok).toBe(false);
    expect(validateSourceMetadata(fakeFile('empty.jpg', 0, 'image/jpeg'))).toMatchObject({
      ok: false,
      code: 'empty-file',
    });
    expect(
      validateSourceMetadata(fakeFile('big.png', MAX_SOURCE_IMAGE_BYTES + 1, 'image/png')),
    ).toMatchObject({ ok: false, code: 'file-too-large' });
  });

  it('does not trust a GIF type or a mismatched extension', () => {
    expect(validateSourceMetadata(fakeFile('photo.jpg', 10, 'image/gif'))).toMatchObject({
      ok: false,
      code: 'unsupported-type',
    });
    expect(validateSourceMetadata(fakeFile('photo.png', 10, 'image/jpeg'))).toMatchObject({
      ok: false,
      code: 'unsupported-type',
    });
  });

  it('accepts exactly 20 MiB and rejects one byte more', () => {
    expect(
      validateSourceMetadata(fakeFile('edge.jpg', MAX_SOURCE_IMAGE_BYTES, 'image/jpeg')).ok,
    ).toBe(true);
    expect(
      validateSourceMetadata(fakeFile('over.jpg', MAX_SOURCE_IMAGE_BYTES + 1, 'image/jpeg')).ok,
    ).toBe(false);
  });
});

describe('text and aggregate helpers', () => {
  it('validates code-point limits and sums source/selected bytes', () => {
    expect(validateDescription('a'.repeat(1000))).toBe(true);
    expect(validateDescription('a'.repeat(1001))).toBe(false);
    expect(validateCaption('😀'.repeat(500))).toBe(true);
    expect(validateCaption('😀'.repeat(501))).toBe(false);
    expect(validateDraftStory('a'.repeat(8000))).toBe(true);
    expect(validateDraftStory('a'.repeat(8001))).toBe(false);

    const memories = [
      memoryItem({ id: 'a', byteSize: 100, selected: true }),
      memoryItem({ id: 'b', byteSize: 250, selected: false }),
    ];
    expect(draftTotals({ memories })).toEqual({
      count: 2,
      byteSize: 350,
      selectedCount: 1,
      selectedByteSize: 100,
    });
  });
});

describe('importImageBatch', () => {
  it('retains valid files in a mixed batch and reports each invalid file', async () => {
    const files = [
      fakeFile('one.jpg', 10, 'image/jpeg'),
      fakeFile('bad.gif', 10, 'image/gif'),
      fakeFile('two.png', 20, ''),
      fakeFile('empty.webp', 0, 'image/webp'),
    ];
    const result = await importImageBatch(files, options());

    expect(result.canceled).toBe(false);
    expect(result.accepted.map((item) => item.file.name)).toEqual(['one.jpg', 'two.png']);
    expect(result.rejected.map((item) => item.fileName)).toEqual(['bad.gif', 'empty.webp']);
    expect(result.accepted.every((item) => item.selected && !item.pinned)).toBe(true);
  });

  it('does not let invalid files consume count or aggregate quota', async () => {
    const existing = Array.from({ length: 49 }, (_, index) =>
      memoryItem({ id: `existing-${index}`, byteSize: 1 }),
    );
    const result = await importImageBatch(
      [fakeFile('bad.svg', 10, 'image/svg+xml'), fakeFile('last.webp', 1, 'image/webp')],
      options({ existing }),
    );

    expect(result.accepted.map((item) => item.file.name)).toEqual(['last.webp']);
    expect(result.rejected[0]?.fileName).toBe('bad.svg');
  });

  it('accepts 50 images and rejects the 51st without decoding it', async () => {
    const decoder = vi.fn<ImageDecoder>(async () => ({ width: 1, height: 1 }));
    const files = Array.from({ length: 51 }, (_, index) =>
      fakeFile(`image-${index}.jpg`, 1, 'image/jpeg'),
    );
    const result = await importImageBatch(files, options({ decoder }));

    expect(result.accepted).toHaveLength(50);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({ fileName: 'image-50.jpg', code: 'count-limit' });
    expect(decoder).toHaveBeenCalledTimes(50);
  });

  it('accepts exactly 100 MiB aggregate and rejects one byte more', async () => {
    const files = [
      ...Array.from({ length: 5 }, (_, index) =>
        fakeFile(`large-${index}.jpg`, MAX_SOURCE_IMAGE_BYTES, 'image/jpeg'),
      ),
      fakeFile('one-byte-over.jpg', 1, 'image/jpeg'),
    ];
    const result = await importImageBatch(files, options());

    expect(MAX_SOURCE_AGGREGATE_BYTES).toBe(100 * 1024 * 1024);
    expect(result.accepted).toHaveLength(5);
    expect(result.accepted.reduce((sum, item) => sum + item.byteSize, 0)).toBe(
      MAX_SOURCE_AGGREGATE_BYTES,
    );
    expect(result.rejected[0]).toMatchObject({
      fileName: 'one-byte-over.jpg',
      code: 'aggregate-limit',
    });
  });

  it('continues after an over-aggregate valid file so a smaller later file fits', async () => {
    const existing = Array.from({ length: 5 }, (_, index) =>
      memoryItem({
        id: `existing-${index}`,
        byteSize: 19 * 1024 * 1024,
      }),
    );
    const result = await importImageBatch(
      [
        fakeFile('too-big-for-remaining.jpg', 6 * 1024 * 1024, 'image/jpeg'),
        fakeFile('fits-exactly.jpg', 5 * 1024 * 1024, 'image/jpeg'),
      ],
      options({ existing }),
    );

    expect(result.rejected[0]).toMatchObject({
      fileName: 'too-big-for-remaining.jpg',
      code: 'aggregate-limit',
    });
    expect(result.accepted.map((item) => item.file.name)).toEqual(['fits-exactly.jpg']);
  });

  it('enforces decoded pixel dimensions at exactly 24,000,000 pixels', async () => {
    const decoder: ImageDecoder = async (file) =>
      file.name === 'ok.jpg' ? { width: 6000, height: 4000 } : { width: 24_000_001, height: 1 };
    const result = await importImageBatch(
      [fakeFile('ok.jpg', 10, 'image/jpeg'), fakeFile('over.jpg', 10, 'image/jpeg')],
      options({ decoder }),
    );

    expect(result.accepted.map((item) => item.file.name)).toEqual(['ok.jpg']);
    expect(result.accepted[0]).toMatchObject({ width: 6000, height: 4000 });
    expect(result.rejected[0]).toMatchObject({ fileName: 'over.jpg', code: 'too-many-pixels' });
  });

  it('reports decoder failures and invalid dimensions without consuming quota', async () => {
    const decoder: ImageDecoder = async (file) => {
      if (file.name === 'broken.jpg') throw new Error('bad bytes');
      if (file.name === 'zero.jpg') return { width: 0, height: 0 };
      return { width: 2, height: 3 };
    };
    const result = await importImageBatch(
      [
        fakeFile('broken.jpg', 10, 'image/jpeg'),
        fakeFile('zero.jpg', 10, 'image/jpeg'),
        fakeFile('good.jpg', 10, 'image/jpeg'),
      ],
      options({ decoder }),
    );

    expect(result.accepted.map((item) => item.file.name)).toEqual(['good.jpg']);
    expect(result.rejected.map((item) => item.code)).toEqual([
      'decode-failed',
      'decode-failed',
    ]);
  });

  it('keeps original file references and does not mutate them', async () => {
    const file = fakeFile('original.png', 123, 'image/png');
    const before = { name: file.name, size: file.size, type: file.type };
    const result = await importImageBatch([file], options());

    expect(result.accepted[0]?.file).toBe(file);
    expect({ name: file.name, size: file.size, type: file.type }).toEqual(before);
  });

  it('cancels between files, discards pending previews, and leaves existing items alone', async () => {
    const controller = new AbortController();
    const existing = memoryItem();
    const revoke = vi.fn();
    let call = 0;
    const decoder: ImageDecoder = async () => {
      call += 1;
      if (call === 2) controller.abort();
      return { width: 5, height: 5, close: vi.fn() };
    };

    const result = await importImageBatch(
      [
        fakeFile('first.jpg', 1, 'image/jpeg'),
        fakeFile('second.jpg', 1, 'image/jpeg'),
        fakeFile('third.jpg', 1, 'image/jpeg'),
      ],
      options({ existing: [existing], decoder, revokePreviewUrl: revoke, signal: controller.signal }),
    );

    expect(result.canceled).toBe(true);
    expect(result.accepted).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:first.jpg-1');
    expect(revoke).not.toHaveBeenCalledWith(existing.previewUrl);
    expect(existing.previewUrl).toBe('blob:existing');
  });

  it('closes a decode result that arrives after cancellation', async () => {
    const controller = new AbortController();
    let resolveDecode: ((value: DecodedImage) => void) | undefined;
    const close = vi.fn();
    const decoder: ImageDecoder = () =>
      new Promise<DecodedImage>((resolve) => {
        resolveDecode = resolve;
      });

    const pending = importImageBatch(
      [fakeFile('slow.jpg', 1, 'image/jpeg')],
      options({ decoder, signal: controller.signal }),
    );
    await vi.waitFor(() => expect(resolveDecode).toBeDefined());
    controller.abort();
    const result = await pending;
    expect(result.canceled).toBe(true);

    resolveDecode?.({ width: 10, height: 10, close });
    await Promise.resolve();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
