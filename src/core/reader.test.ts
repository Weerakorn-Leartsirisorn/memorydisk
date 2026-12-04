// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildRawZip, type RawEntry } from '../../tests/fixtures/rawZip';
import { syntheticInput } from '../../tests/fixtures/synthetic';
import { TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import { MAX_DISK_BYTES } from './constants';
import { InvalidFileError, InvalidImageError, InvalidManifestError, UnsupportedFormatError } from './errors';
import { crc32, readMemoryDisk } from './reader';
import { buildManifest, serializeManifest, writeMemoryDisk, type WriterInput } from './writer';

const encoder = new TextEncoder();

async function writeBytes(input: WriterInput = syntheticInput()): Promise<Uint8Array> {
  const result = await writeMemoryDisk(input);
  if (!result.ok) throw new Error(`writer failed: ${result.error.code}`);
  return result.value.bytes;
}

/** Valid entries equivalent to the writer's output, as raw ZIP entries. */
function validEntries(overrides: { manifest?: unknown; story?: string } = {}): RawEntry[] {
  const input = syntheticInput();
  const manifest = overrides.manifest ?? buildManifest(input);
  return [
    { name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest)) },
    { name: 'story.md', data: encoder.encode(overrides.story ?? input.story) },
    { name: 'images/001.webp', data: TINY_WEBP_BYTES },
    { name: 'images/002.webp', data: TINY_WEBP_BYTES },
  ];
}

async function reasonOf(bytes: Uint8Array): Promise<string> {
  const result = await readMemoryDisk(bytes);
  if (result.ok) throw new Error('Expected the archive to be rejected.');
  if (result.error instanceof InvalidFileError) return result.error.reason;
  return result.error.code;
}

describe('readMemoryDisk: valid archives', () => {
  it('round-trips actual writer output with identical manifest, story and image bytes', async () => {
    const input = syntheticInput();
    const written = await writeMemoryDisk(input);
    if (!written.ok) throw new Error('writer failed');

    const result = await readMemoryDisk(written.value.bytes);
    if (!result.ok) throw new Error(`reader rejected valid archive: ${result.error.message}`);

    expect(result.value.manifest).toEqual(written.value.manifest);
    expect(result.value.story).toBe(input.story);
    expect(result.value.archiveByteSize).toBe(written.value.byteSize);
    expect(result.value.images.map((image) => image.id)).toEqual(['memory-001', 'memory-002']);
    expect(result.value.images.map((image) => image.caption)).toEqual([
      'Our first day at the beach.',
      'The walk home.',
    ]);
    expect(result.value.images[0]?.pinned).toBe(true);
    expect(result.value.images[1]?.pinned).toBe(false);
    expect(Array.from(result.value.images[0]?.bytes ?? [])).toEqual(Array.from(TINY_WEBP_BYTES));
    expect(result.value.images[0]).toMatchObject({ width: 1, height: 1 });
  });

  it('accepts a notes-only disk', async () => {
    const result = await readMemoryDisk(await writeBytes(syntheticInput({ images: [] })));
    expect(result.ok && result.value.images.length).toBe(0);
  });

  it('accepts DEFLATE text entries and an explicit images/ directory entry', async () => {
    const entries = validEntries().map((entry) =>
      entry.name.endsWith('.json') || entry.name.endsWith('.md')
        ? { ...entry, method: 8 as const }
        : entry,
    );
    entries.push({ name: 'images/', data: new Uint8Array(0) });
    const result = await readMemoryDisk(buildRawZip(entries));
    expect(result.ok).toBe(true);
  });

  it('round-trips generated text content (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 40 }).filter((value) => value.trim().length > 0),
        fc.string({ maxLength: 200 }),
        fc.string({ maxLength: 60 }),
        async (title, story, caption) => {
          const input = syntheticInput({
            title,
            story,
            images: [{ id: 'm1', bytes: TINY_WEBP_BYTES, caption }],
          });
          const written = await writeMemoryDisk(input);
          if (!written.ok) return;
          const result = await readMemoryDisk(written.value.bytes);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.value.story).toBe(story);
          expect(result.value.manifest.title).toBe(title.trim());
          expect(result.value.images[0]?.caption).toBe(caption);
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe('readMemoryDisk: container rejection', () => {
  it('rejects archives larger than 1,474,560 bytes before parsing', async () => {
    expect(await reasonOf(new Uint8Array(MAX_DISK_BYTES + 1))).toBe('too-large');
  });

  it('rejects empty, garbage and truncated input', async () => {
    expect(await reasonOf(new Uint8Array(0))).toBe('empty-file');
    expect(await reasonOf(encoder.encode('definitely not a zip archive at all'))).toBe('not-a-zip');
    const valid = await writeBytes();
    expect(await reasonOf(valid.slice(0, Math.floor(valid.length / 2)))).toBe('not-a-zip');
    expect(await reasonOf(valid.slice(0, valid.length - 1))).toBe('not-a-zip');
  });

  it('rejects a stored entry whose bytes were corrupted (CRC mismatch)', async () => {
    const bytes = (await writeBytes()).slice();
    const offset = bytes.findIndex((_, index) => index > 30 && bytes[index] === 0x4c && bytes[index - 1] === 0x38);
    expect(offset).toBeGreaterThan(0);
    bytes[offset + 12] = (bytes[offset + 12] ?? 0) ^ 0xff;
    expect(await reasonOf(bytes)).toBe('crc-mismatch');
  });

  it.each([
    ['parent traversal', '../evil.txt'],
    ['nested traversal', 'images/../../evil.txt'],
    ['absolute path', '/etc/passwd'],
    ['backslash path', 'images\\001.webp'],
    ['drive letter', 'C:/Windows/evil.txt'],
    ['NUL byte', 'story.md\u0000.png'],
    ['dot segment', './story.md'],
  ])('rejects %s', async (_label, name) => {
    const bytes = buildRawZip([...validEntries(), { name, data: encoder.encode('x') }]);
    expect(await reasonOf(bytes)).toBe('unsafe-path');
  });

  it('rejects duplicate entries, including case-only duplicates', async () => {
    const duplicate = buildRawZip([...validEntries(), { name: 'story.md', data: encoder.encode('x') }]);
    expect(await reasonOf(duplicate)).toBe('duplicate-entry');
    const caseOnly = buildRawZip([...validEntries(), { name: 'STORY.md', data: encoder.encode('x') }]);
    expect(await reasonOf(caseOnly)).toBe('duplicate-entry');
  });

  it('rejects unexpected files and folders', async () => {
    for (const name of ['readme.txt', 'images/001.png', 'evil/', 'images/a/b.webp']) {
      const bytes = buildRawZip([...validEntries(), { name, data: new Uint8Array(0) }]);
      expect(await reasonOf(bytes)).toBe('unexpected-entry');
    }
  });

  it('rejects a well-named image the manifest does not reference', async () => {
    const bytes = buildRawZip([
      ...validEntries(),
      { name: 'images/003.webp', data: TINY_WEBP_BYTES },
    ]);
    expect(await reasonOf(bytes)).toBe('unexpected-entry');
  });

  it('rejects encrypted entries, symlinks and unsupported compression', async () => {
    const encrypted = validEntries();
    encrypted[1] = { ...encrypted[1]!, flags: 1 };
    expect(await reasonOf(buildRawZip(encrypted))).toBe('encrypted');

    const symlink = validEntries();
    symlink[1] = { ...symlink[1]!, madeBy: (3 << 8) | 20, externalAttributes: (0o120777 << 16) >>> 0 };
    expect(await reasonOf(buildRawZip(symlink))).toBe('unexpected-entry');

    const bytes = buildRawZip(validEntries()).slice();
    const view = new DataView(bytes.buffer);
    view.setUint16(8, 12, true); // local header method -> bzip2
    expect(await reasonOf(bytes)).toBe('header-mismatch');
  });

  it('rejects more than 53 entries', async () => {
    const entries: RawEntry[] = [...validEntries()];
    for (let index = 0; index < 60; index += 1) {
      entries.push({ name: `images/x${index}.webp`, data: new Uint8Array(0) });
    }
    expect(await reasonOf(buildRawZip(entries))).toBe('too-many-entries');
  });
});

describe('readMemoryDisk: decompression limits', () => {
  const zeros = (size: number) => new Uint8Array(size);

  it('aborts when an entry inflates past its declared size, whatever the headers say', async () => {
    const entries = validEntries();
    // 3 MiB of zeros compresses to a few KiB but the headers claim 100 bytes.
    entries[1] = { name: 'story.md', data: zeros(3 * 1024 * 1024), method: 8, declaredSize: 100 };
    const bytes = buildRawZip(entries);
    expect(bytes.byteLength).toBeLessThan(20_000);
    expect(await reasonOf(bytes)).toBe('size-limit');
  });

  it('rejects declared text entries larger than 128 KiB', async () => {
    const entries = validEntries();
    entries[1] = { name: 'story.md', data: zeros(200 * 1024), method: 8 };
    expect(await reasonOf(buildRawZip(entries))).toBe('entry-too-large');
  });

  it('rejects archives whose aggregate expanded size exceeds 4 MiB', async () => {
    const big = zeros(1_400_000);
    const entries = [
      ...validEntries(),
      { name: 'images/003.webp', data: big, method: 8 as const },
      { name: 'images/004.webp', data: big, method: 8 as const },
      { name: 'images/005.webp', data: big, method: 8 as const },
    ];
    const bytes = buildRawZip(entries);
    expect(bytes.byteLength).toBeLessThan(MAX_DISK_BYTES);
    expect(await reasonOf(bytes)).toBe('expanded-too-large');
  });

  it('rejects an entry that inflates to less than its declared size', async () => {
    const entries = validEntries();
    entries[1] = { ...entries[1]!, method: 8, declaredSize: 500 };
    expect(await reasonOf(buildRawZip(entries))).toBe('size-mismatch');
  });

  it('rejects corrupt DEFLATE data', async () => {
    const bytes = buildRawZip(validEntries().map((entry, index) => (index === 1 ? { ...entry, method: 8 as const } : entry))).slice();
    // story.md is the second local entry; scramble its compressed payload.
    const view = new DataView(bytes.buffer);
    const firstSize = view.getUint32(18, true);
    const firstNameLength = view.getUint16(26, true);
    const secondOffset = 30 + firstNameLength + firstSize;
    const dataStart = secondOffset + 30 + view.getUint16(secondOffset + 26, true);
    bytes.fill(0xff, dataStart, dataStart + 4);
    expect(['corrupt-data', 'crc-mismatch', 'size-mismatch']).toContain(await reasonOf(bytes));
  });
});

describe('readMemoryDisk: content validation', () => {
  it('rejects an invalid manifest schema', async () => {
    const manifest = { ...buildManifest(syntheticInput()), extra: 'field' };
    const result = await readMemoryDisk(buildRawZip(validEntries({ manifest })));
    expect(!result.ok && result.error).toBeInstanceOf(InvalidManifestError);

    const { title: _title, ...missingTitle } = buildManifest(syntheticInput());
    const missing = await readMemoryDisk(buildRawZip(validEntries({ manifest: missingTitle })));
    expect(!missing.ok && missing.error).toBeInstanceOf(InvalidManifestError);
  });

  it('rejects manifest paths outside the generated images/ pattern', async () => {
    const manifest = buildManifest(syntheticInput());
    const unsafe = { ...manifest, memories: [{ ...manifest.memories[0], path: '../x.webp' }] };
    const result = await readMemoryDisk(buildRawZip(validEntries({ manifest: unsafe })));
    expect(!result.ok && result.error).toBeInstanceOf(InvalidManifestError);
  });

  it('rejects an unsupported format version and non-JSON manifests', async () => {
    const future = { ...buildManifest(syntheticInput()), formatVersion: 2 };
    const result = await readMemoryDisk(buildRawZip(validEntries({ manifest: future })));
    expect(!result.ok && result.error).toBeInstanceOf(UnsupportedFormatError);

    const entries = validEntries();
    entries[0] = { name: 'manifest.json', data: encoder.encode('{not json') };
    const bad = await readMemoryDisk(buildRawZip(entries));
    expect(!bad.ok && bad.error).toBeInstanceOf(InvalidManifestError);
  });

  it('rejects a manifest-referenced image that is missing', async () => {
    const entries = validEntries().filter((entry) => entry.name !== 'images/002.webp');
    const result = await readMemoryDisk(buildRawZip(entries));
    expect(!result.ok && result.error).toBeInstanceOf(InvalidManifestError);
  });

  it('rejects missing manifest.json or story.md', async () => {
    expect(await reasonOf(buildRawZip(validEntries().filter((e) => e.name !== 'manifest.json')))).toBe('missing-entry');
    expect(await reasonOf(buildRawZip(validEntries().filter((e) => e.name !== 'story.md')))).toBe('missing-entry');
  });

  it('rejects image bytes that are not WebP', async () => {
    const entries = validEntries();
    const fake = encoder.encode('GIF89a not a webp');
    const manifest = buildManifest(syntheticInput());
    const patched = {
      ...manifest,
      memories: manifest.memories.map((memory, index) =>
        index === 0 ? { ...memory, byteSize: fake.byteLength } : memory,
      ),
    };
    entries[0] = { name: 'manifest.json', data: serializeManifest(patched) };
    entries[2] = { name: 'images/001.webp', data: fake };
    const result = await readMemoryDisk(buildRawZip(entries));
    expect(!result.ok && result.error).toBeInstanceOf(InvalidImageError);
  });

  it('rejects an image whose size differs from the manifest', async () => {
    const entries = validEntries();
    entries[2] = { name: 'images/001.webp', data: new Uint8Array([...TINY_WEBP_BYTES, 0, 0]) };
    expect(await reasonOf(buildRawZip(entries))).toBe('size-mismatch');
  });

  it('rejects WebP headers declaring more than 1280 pixels on a side', async () => {
    // Structurally valid RIFF/WEBP with a VP8X chunk declaring a 2000x10 canvas.
    const vp8x = new Uint8Array(30);
    vp8x.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    vp8x.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0], 12);
    vp8x.set([0, 0, 0, 0, 0xcf, 0x07, 0, 9, 0, 0], 20);
    const manifest = buildManifest(syntheticInput({ images: [{ id: 'a', bytes: TINY_WEBP_BYTES, caption: '' }] }));
    const patched = { ...manifest, memories: [{ ...manifest.memories[0]!, byteSize: vp8x.byteLength }] };
    const bytes = buildRawZip([
      { name: 'manifest.json', data: serializeManifest(patched) },
      { name: 'story.md', data: encoder.encode('') },
      { name: 'images/001.webp', data: vp8x },
    ]);
    expect(await reasonOf(bytes)).toBe('image-too-large');
  });

  it('rejects invalid UTF-8 and over-long story text', async () => {
    const entries = validEntries();
    entries[1] = { name: 'story.md', data: new Uint8Array([0xff, 0xfe, 0xfd]) };
    expect(await reasonOf(buildRawZip(entries))).toBe('invalid-utf8');

    const long = validEntries({ story: 'x'.repeat(8001) });
    const result = await readMemoryDisk(buildRawZip(long));
    expect(!result.ok && result.error).toBeInstanceOf(InvalidManifestError);
  });

  it('keeps story markup as plain text without altering it', async () => {
    const story = '<script>alert(1)</script> **bold** <img src=x onerror=alert(1)>';
    const result = await readMemoryDisk(await writeBytes(syntheticInput({ story })));
    expect(result.ok && result.value.story).toBe(story);
  });
});

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
  });
});
