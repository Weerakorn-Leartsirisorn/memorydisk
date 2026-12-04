// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { syntheticInput } from '../../tests/fixtures/synthetic';
import { TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import { writeMemoryDisk } from '../core/writer';
import { readArchiveBlob, type ImageProbe } from './archiveReader';
import { createLibraryService } from './libraryService';
import { LibraryStorageError, type DiskSummary, type LibraryStorage, type StoredDisk } from './libraryStorage';

/** Real-logic in-memory storage; the IndexedDB layer is covered by Playwright. */
function memoryStorage(options: { failWrites?: () => boolean } = {}): LibraryStorage & {
  rows: Map<string, StoredDisk>;
} {
  const rows = new Map<string, StoredDisk>();
  const guard = () => {
    if (options.failWrites?.() === true) {
      throw new LibraryStorageError('quota', 'Browser storage is full.');
    }
  };
  return {
    rows,
    list: async () =>
      [...rows.values()].map((row) => row.summary).sort((a, b) => b.savedAt.localeCompare(a.savedAt)),
    get: async (id) => rows.get(id),
    add: async (disk) => {
      guard();
      if (rows.has(disk.summary.id)) throw new Error('exists');
      rows.set(disk.summary.id, disk);
    },
    replace: async (disk) => {
      guard();
      rows.set(disk.summary.id, disk);
    },
    remove: async (id) => {
      rows.delete(id);
    },
  };
}

// Node has no createImageBitmap; the real browser decode is exercised in Playwright.
const probe: ImageProbe = async () => ({ width: 1, height: 1 });

async function verified(overrides = {}) {
  const written = await writeMemoryDisk(syntheticInput(overrides));
  if (!written.ok) throw new Error('writer failed');
  const result = await readArchiveBlob(written.value.blob, { probe });
  if (!result.ok) throw new Error(`reader failed: ${result.error.message}`);
  return { archive: result.value, blob: written.value.blob };
}

let tick = 0;
function service(storage: LibraryStorage) {
  let id = 0;
  return createLibraryService({
    storage,
    probe,
    createId: () => `local-${(id += 1)}`,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, (tick += 1))),
  });
}

describe('library service', () => {
  it('saves the exact validated bytes and reports the actual archive size', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    const { archive, blob } = await verified();

    const outcome = await library.save(archive);
    expect(outcome.status).toBe('saved');
    if (outcome.status !== 'saved') return;
    expect(outcome.summary).toMatchObject({
      diskId: 'disk-001',
      title: 'Summer 2026',
      color: '#A58CDA',
      memoryCount: 2,
      byteSize: blob.size,
    });

    const exported = await library.exportArchive(outcome.summary.id);
    expect(new Uint8Array(await exported.blob.arrayBuffer())).toEqual(
      new Uint8Array(await blob.arrayBuffer()),
    );
  });

  it('reports a collision and writes nothing until the user chooses', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    const first = await verified();
    await library.save(first.archive);

    const second = await verified({ title: 'Edited title' });
    const outcome = await library.save(second.archive);
    expect(outcome.status).toBe('collision');
    expect(storage.rows.size).toBe(1);
    expect([...storage.rows.values()][0]?.summary.title).toBe('Summer 2026');
  });

  it('replaces in place or keeps both with distinct local ids', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    await library.save((await verified()).archive);
    const edited = (await verified({ title: 'Edited title' })).archive;

    const replaced = await library.save(edited, 'replace');
    expect(replaced).toMatchObject({ status: 'saved', replaced: true });
    expect(storage.rows.size).toBe(1);
    expect([...storage.rows.values()][0]?.summary.title).toBe('Edited title');

    const both = await library.save((await verified({ title: 'Third' })).archive, 'keep-both');
    expect(both).toMatchObject({ status: 'saved', replaced: false });
    const list = await library.list();
    expect(list).toHaveLength(2);
    expect(new Set(list.map((disk: DiskSummary) => disk.id)).size).toBe(2);
  });

  it('leaves the existing disk intact when a write fails', async () => {
    let fail = false;
    const storage = memoryStorage({ failWrites: () => fail });
    const library = service(storage);
    await library.save((await verified()).archive);
    const before = [...storage.rows.values()][0]!;

    fail = true;
    const edited = (await verified({ title: 'Edited title' })).archive;
    await expect(library.save(edited, 'replace')).rejects.toBeInstanceOf(LibraryStorageError);
    expect([...storage.rows.values()][0]).toBe(before);
  });

  it('opens a stored disk through the safe reader and rejects tampered storage', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    const saved = await library.save((await verified()).archive);
    if (saved.status !== 'saved') throw new Error('expected save');

    const opened = await library.open(saved.summary.id);
    expect(opened.ok && opened.value.archive.manifest.title).toBe('Summer 2026');
    expect(opened.ok && opened.value.archive.images[0]?.bytes).toEqual(TINY_WEBP_BYTES);

    const stored = storage.rows.get(saved.summary.id)!;
    storage.rows.set(saved.summary.id, { ...stored, archive: new Uint8Array(100).buffer });
    expect((await library.open(saved.summary.id)).ok).toBe(false);
  });

  it('rejects an invalid file without touching storage', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    const result = await library.verify(new Blob(['not a memorydisk']));
    expect(result.ok).toBe(false);
    expect(storage.rows.size).toBe(0);
  });

  it('rejects an image the browser cannot decode', async () => {
    const written = await writeMemoryDisk(syntheticInput());
    if (!written.ok) throw new Error('writer failed');
    const result = await readArchiveBlob(written.value.blob, {
      probe: async () => {
        throw new Error('decode failed');
      },
    });
    expect(!result.ok && result.error.code).toBe('invalid-image');
  });

  it('removes a disk', async () => {
    const storage = memoryStorage();
    const library = service(storage);
    const saved = await library.save((await verified()).archive);
    if (saved.status !== 'saved') throw new Error('expected save');
    await library.remove(saved.summary.id);
    expect(await library.list()).toHaveLength(0);
  });
});
