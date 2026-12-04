// @vitest-environment node
import fc from 'fast-check';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { padWebpToSize, TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import { syntheticInput } from '../../tests/fixtures/synthetic';
import { MAX_DISK_BYTES } from './constants';
import { CapacityExceededError, InvalidImageError } from './errors';
import { imagePathForIndex, utf8ByteLength } from './manifest';
import {
  buildManifest,
  serializeManifest,
  writeMemoryDisk,
  type WriterInput,
  type WrittenArchive,
} from './writer';

async function writeOk(input: WriterInput): Promise<WrittenArchive> {
  const result = await writeMemoryDisk(input);
  if (!result.ok) {
    throw new Error(`Expected a written archive, received ${result.error.code}.`);
  }
  return result.value;
}

/** Reads the compression method from a ZIP local file header. */
function localEntryCompressionMethod(bytes: Uint8Array, entryName: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  while (offset + 30 <= bytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    if (name === entryName) return method;
    offset += 30 + nameLength + extraLength + compressedSize;
  }

  throw new Error(`Local header not found for ${entryName}`);
}

interface TunedArchive {
  readonly archive: WrittenArchive;
  readonly imageSize: number;
  readonly story: string;
}

function boundaryInput(imageSize: number, story: string): WriterInput {
  return syntheticInput({
    story,
    images: [
      {
        id: 'memory-001',
        bytes: padWebpToSize(imageSize),
        caption: 'Synthetic boundary fixture.',
        pinned: true,
      },
    ],
  });
}

/**
 * Tunes a stored (STORE) image/story payload until the real archive is
 * exactly the target size. WebP fixtures are even-sized, so a one-byte
 * story change flips parity and the remaining even delta is added to the
 * image. This relies on the writer's actual ZIP output, not an estimate.
 */
async function tuneArchiveSize(target: number): Promise<TunedArchive> {
  let imageSize = 1_400_000;
  let story = 'B'.repeat(100);
  let result = await writeMemoryDisk(boundaryInput(imageSize, story));

  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (!result.ok) {
      throw new Error(`Tuning write failed with ${result.error.code}.`);
    }
    const delta = target - result.value.byteSize;
    if (delta === 0) return { archive: result.value, imageSize, story };

    if (delta % 2 !== 0) {
      story += 'B';
      result = await writeMemoryDisk(boundaryInput(imageSize, story));
      continue;
    }

    imageSize += delta;
    if (imageSize < 38 || imageSize % 2 !== 0) {
      throw new Error(`Tuned image size ${imageSize} is not a valid even fixture size.`);
    }
    result = await writeMemoryDisk(boundaryInput(imageSize, story));
  }

  throw new Error(`Could not tune archive to ${target} bytes.`);
}

describe('writeMemoryDisk', () => {
  it('writes a real ZIP with exact entries, safe paths and unchanged bytes', async () => {
    const input = syntheticInput();
    const archive = await writeOk(input);
    const zip = await JSZip.loadAsync(archive.bytes);

    expect(archive.entryNames).toEqual([
      'manifest.json',
      'story.md',
      'images/001.webp',
      'images/002.webp',
    ]);
    expect(Object.keys(zip.files).sort()).toEqual([...archive.entryNames].sort());
    expect(zip.files['images/']).toBeUndefined();

    expect(archive.manifest.memories.map((memory) => memory.path)).toEqual([
      'images/001.webp',
      'images/002.webp',
    ]);
    expect(archive.manifest.memories.map((memory) => memory.byteSize)).toEqual([
      TINY_WEBP_BYTES.byteLength,
      TINY_WEBP_BYTES.byteLength,
    ]);

    for (const [index, image] of input.images.entries()) {
      const path = imagePathForIndex(index);
      const entry = zip.file(path);
      expect(entry).not.toBeNull();
      const bytes = await entry!.async('uint8array');
      expect(bytes).toEqual(image.bytes);
    }

    expect(await zip.file('story.md')!.async('string')).toBe(input.story);
    const manifestText = await zip.file('manifest.json')!.async('string');
    expect(JSON.parse(manifestText)).toEqual(archive.manifest);
    expect(serializeManifest(archive.manifest)).toEqual(
      new TextEncoder().encode(manifestText),
    );

    const rawPayloadBytes =
      serializeManifest(archive.manifest).byteLength +
      new TextEncoder().encode(input.story).byteLength +
      input.images.reduce((total, image) => total + image.bytes.byteLength, 0);
    expect(archive.byteSize).toBeGreaterThan(rawPayloadBytes);
  });

  it('measures the real Blob and byte array as the authoritative size', async () => {
    const archive = await writeOk(syntheticInput());
    expect(archive.blob).toBeInstanceOf(Blob);
    expect(archive.blob.size).toBe(archive.bytes.byteLength);
    expect(archive.byteSize).toBe(archive.blob.size);
    expect(archive.byteSize).toBe(archive.bytes.byteLength);
  });

  it('stores WebP entries with the STORE compression method', async () => {
    const archive = await writeOk(syntheticInput());
    expect(localEntryCompressionMethod(archive.bytes, 'images/001.webp')).toBe(0);
    expect(localEntryCompressionMethod(archive.bytes, 'images/002.webp')).toBe(0);
  });

  it('preserves input bytes, order and metadata', async () => {
    const first = padWebpToSize(4096);
    const second = padWebpToSize(2048);
    const input = syntheticInput({
      title: '  Keep me  ',
      images: [
        { id: 'first', bytes: first, caption: 'First', pinned: true },
        { id: 'second', bytes: second, caption: 'Second' },
      ],
    });
    const firstSnapshot = first.slice();
    const secondSnapshot = second.slice();
    const inputSnapshot = JSON.stringify(input);

    const archive = await writeOk(input);

    expect(first).toEqual(firstSnapshot);
    expect(second).toEqual(secondSnapshot);
    expect(JSON.stringify(input)).toBe(inputSnapshot);
    expect(archive.manifest.title).toBe('Keep me');
    expect(archive.manifest.memories.map((memory) => memory.id)).toEqual(['first', 'second']);
  });

  it('produces deterministic bytes for the same input and createdAt', async () => {
    const input = syntheticInput();
    const first = await writeOk(input);
    const second = await writeOk(input);
    expect(first.bytes).toEqual(second.bytes);

    const zip = await JSZip.loadAsync(first.bytes);
    const entryDate = zip.file('manifest.json')?.date;
    expect(entryDate).toBeInstanceOf(Date);
    expect(entryDate?.getFullYear()).toBe(2026);
    expect(entryDate?.getMonth()).toBe(10);
    expect(entryDate?.getDate()).toBe(30);
  });

  it('rejects malformed WebP bytes as a typed invalid-image failure', async () => {
    const result = await writeMemoryDisk(
      syntheticInput({
        images: [{ id: 'bad', bytes: new Uint8Array([1, 2, 3]), caption: 'Bad' }],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(InvalidImageError);
    expect(result.error.code).toBe('invalid-image');
    expect(result.error).toMatchObject({ imageIndex: 0, reason: 'too-short' });
  });

  it('rejects invalid metadata and text before packaging', async () => {
    const cases: WriterInput[] = [
      syntheticInput({ title: '' }),
      syntheticInput({ id: '../unsafe' }),
      syntheticInput({ color: 'blue' }),
      syntheticInput({ createdAt: 'not-a-date' }),
      syntheticInput({ story: 'a'.repeat(8001) }),
      syntheticInput({ description: 'a'.repeat(1001) }),
      syntheticInput({
        images: [{ id: 'bad id', bytes: TINY_WEBP_BYTES, caption: 'x' }],
      }),
      syntheticInput({
        images: [{ id: 'ok', bytes: TINY_WEBP_BYTES, caption: 'a'.repeat(501) }],
      }),
    ];

    for (const input of cases) {
      const result = await writeMemoryDisk(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid-manifest');
    }
  });

  it('round-trips Thai and emoji text exactly and counts UTF-8 bytes', async () => {
    const input = syntheticInput({
      title: 'ทริปฤดูร้อน 😀',
      description: 'ทะเลใสและพระอาทิตย์ตก 🌊',
      story: '# บันทึก\n\nความทรงจำ 😀😃\n',
      images: [
        {
          id: 'memory-001',
          bytes: TINY_WEBP_BYTES,
          caption: 'วันที่หนึ่ง 😀',
          pinned: true,
        },
      ],
    });

    expect(new TextEncoder().encode(input.title).byteLength).toBeGreaterThan(input.title.length);
    expect(new TextEncoder().encode(input.description).byteLength).toBeGreaterThan(
      input.description.length,
    );
    expect(new TextEncoder().encode(input.story).byteLength).toBeGreaterThan(input.story.length);

    const archive = await writeOk(input);
    const zip = await JSZip.loadAsync(archive.bytes);

    expect(await zip.file('story.md')!.async('string')).toBe(input.story);
    const manifestText = await zip.file('manifest.json')!.async('string');
    expect(JSON.parse(manifestText)).toEqual(archive.manifest);
    expect(archive.manifest.title).toBe(input.title);
    expect(archive.manifest.memories[0]?.caption).toBe('วันที่หนึ่ง 😀');

    const manifestBytes = await zip.file('manifest.json')!.async('uint8array');
    const storyBytes = await zip.file('story.md')!.async('uint8array');
    expect(manifestBytes.byteLength).toBe(utf8ByteLength(manifestText));
    expect(manifestBytes.byteLength).toBeGreaterThan(manifestText.length);
    expect(storyBytes.byteLength).toBe(utf8ByteLength(input.story));
    expect(storyBytes.byteLength).toBeGreaterThan(input.story.length);
  });

  it('adds the exact UTF-8 byte difference to the final archive size', async () => {
    const ascii = await writeOk(syntheticInput({ story: 'a' }));
    const emoji = await writeOk(syntheticInput({ story: '😀' }));
    expect(utf8ByteLength('😀') - utf8ByteLength('a')).toBe(3);
    expect(emoji.byteSize - ascii.byteSize).toBe(3);
  });

  it('accepts real archives at exactly 1,474,559 and 1,474,560 bytes', async () => {
    const below = await tuneArchiveSize(1_474_559);
    expect(below.archive.byteSize).toBe(1_474_559);
    expect(below.archive.bytes.byteLength).toBe(1_474_559);
    expect(below.archive.blob.size).toBe(1_474_559);

    const atCap = await tuneArchiveSize(1_474_560);
    expect(atCap.archive.byteSize).toBe(1_474_560);
    expect(atCap.archive.bytes.byteLength).toBe(1_474_560);
    expect(atCap.archive.blob.size).toBe(1_474_560);
  });

  it('refuses a real 1,474,561-byte archive and returns no blob', async () => {
    const atCap = await tuneArchiveSize(MAX_DISK_BYTES);
    const result = await writeMemoryDisk(boundaryInput(atCap.imageSize, `${atCap.story}B`));

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error).toBeInstanceOf(CapacityExceededError);
    expect(result.error).toMatchObject({
      code: 'capacity-exceeded',
      actualBytes: 1_474_561,
      maxBytes: MAX_DISK_BYTES,
      overBy: 1,
    });
    expect('value' in result).toBe(false);
    expect('blob' in result).toBe(false);
  });

  it('builds manifests from actual bytes without caller-controlled paths', () => {
    const manifest = buildManifest(
      syntheticInput({
        images: [
          { id: 'a', bytes: padWebpToSize(100), caption: 'A' },
          { id: 'b', bytes: padWebpToSize(200), caption: 'B' },
        ],
      }),
    );

    expect(manifest.memories).toEqual([
      { id: 'a', path: 'images/001.webp', caption: 'A', byteSize: 100 },
      { id: 'b', path: 'images/002.webp', caption: 'B', byteSize: 200 },
    ]);
  });

  it('property: generated valid inputs preserve order and the exact size invariant', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ maxLength: 12 }), { minLength: 0, maxLength: 4 }),
        fc.string({ maxLength: 40 }),
        async (captions, story) => {
          const input = syntheticInput({
            story,
            images: captions.map((caption, index) => ({
              id: `memory-${index}`,
              bytes: TINY_WEBP_BYTES,
              caption,
            })),
          });

          const result = await writeMemoryDisk(input);
          if (result.ok) {
            expect(result.value.byteSize).toBeLessThanOrEqual(MAX_DISK_BYTES);
            expect(result.value.bytes.byteLength).toBe(result.value.byteSize);
            expect(result.value.entryNames).toEqual([
              'manifest.json',
              'story.md',
              ...captions.map((_, index) => imagePathForIndex(index)),
            ]);
            expect(result.value.manifest.memories.map((memory) => memory.caption)).toEqual(
              captions,
            );
          } else {
            expect(result.error).toBeInstanceOf(CapacityExceededError);
            if (result.error instanceof CapacityExceededError) {
              expect(result.error.actualBytes).toBeGreaterThan(MAX_DISK_BYTES);
              expect(result.error.overBy).toBe(result.error.actualBytes - MAX_DISK_BYTES);
            }
          }
        },
      ),
      { seed: 0x5eed, numRuns: 20 },
    );
  });

  it('property: oversized real archives are refused with measured bytes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 650_000, max: 800_000 }),
        fc.string({ maxLength: 20 }),
        async (halfSize, caption) => {
          const result = await writeMemoryDisk(
            syntheticInput({
              images: [
                {
                  id: 'memory-001',
                  bytes: padWebpToSize(halfSize * 2),
                  caption,
                },
              ],
            }),
          );

          if (result.ok) {
            expect(result.value.byteSize).toBeLessThanOrEqual(MAX_DISK_BYTES);
            expect(result.value.blob.size).toBe(result.value.bytes.byteLength);
          } else {
            expect(result.error).toBeInstanceOf(CapacityExceededError);
            if (result.error instanceof CapacityExceededError) {
              expect(result.error.actualBytes).toBeGreaterThan(MAX_DISK_BYTES);
              expect(result.error.overBy).toBe(result.error.actualBytes - MAX_DISK_BYTES);
            }
            expect('blob' in result).toBe(false);
          }
        },
      ),
      { seed: 0x5eed, numRuns: 12 },
    );
  }, 30_000);
});
