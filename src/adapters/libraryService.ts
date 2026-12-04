import type { MemoryDiskError, Result } from '../core/errors';
import { readArchiveBlob, type ImageProbe, type VerifiedArchive } from './archiveReader';
import {
  LibraryStorageError,
  type DiskSummary,
  type LibraryStorage,
  type StoredDisk,
} from './libraryStorage';

export type SaveResolution = 'replace' | 'keep-both';

export type SaveOutcome =
  | { readonly status: 'saved'; readonly summary: DiskSummary; readonly replaced: boolean }
  | {
      readonly status: 'collision';
      /** The saved copy that has the same disk id as the incoming archive. */
      readonly existing: DiskSummary;
    };

export interface OpenedDisk {
  readonly summary: DiskSummary;
  readonly archive: VerifiedArchive;
}

export interface LibraryService {
  list(): Promise<DiskSummary[]>;
  /** Validates a Blob/File with the safe reader without saving anything. */
  verify(blob: Blob): Promise<Result<VerifiedArchive, MemoryDiskError>>;
  /**
   * Saves an already verified archive. When the library already has a disk with
   * the same manifest id and no resolution is given, nothing is written and a
   * collision is reported. Nothing is ever overwritten silently.
   */
  save(archive: VerifiedArchive, resolution?: SaveResolution): Promise<SaveOutcome>;
  /** Re-validates the stored bytes before returning them for display. */
  open(id: string): Promise<Result<OpenedDisk, MemoryDiskError>>;
  /** Stored archive bytes, unchanged, for export. */
  exportArchive(id: string): Promise<{ summary: DiskSummary; blob: Blob }>;
  remove(id: string): Promise<void>;
}

export interface LibraryServiceOptions {
  readonly storage: LibraryStorage;
  readonly probe?: ImageProbe;
  readonly createId?: () => string;
  readonly now?: () => Date;
}

function summarize(
  archive: VerifiedArchive,
  id: string,
  savedAt: string,
): DiskSummary {
  const { manifest } = archive;
  return {
    id,
    diskId: manifest.id,
    title: manifest.title,
    description: manifest.description,
    color: manifest.color,
    createdAt: manifest.createdAt,
    savedAt,
    memoryCount: manifest.memories.length,
    byteSize: archive.bytes.byteLength,
  };
}

export function createLibraryService(options: LibraryServiceOptions): LibraryService {
  const { storage } = options;
  const createId = options.createId ?? (() => crypto.randomUUID());
  const now = options.now ?? (() => new Date());

  async function requireDisk(id: string): Promise<StoredDisk> {
    const stored = await storage.get(id);
    if (stored === undefined) {
      throw new LibraryStorageError('failed', 'This disk is no longer in the library.');
    }
    return stored;
  }

  return {
    list: () => storage.list(),

    verify: (blob) => readArchiveBlob(blob, { probe: options.probe }),

    async save(archive, resolution) {
      const existingDisks = await storage.list();
      const sameDisk = existingDisks.filter((disk) => disk.diskId === archive.manifest.id);
      // list() is newest first, so index 0 is the most recently saved copy.
      const existing = sameDisk[0];

      if (existing !== undefined && resolution === undefined) {
        return { status: 'collision', existing };
      }

      const savedAt = now().toISOString();
      const copy = archive.bytes.slice().buffer;

      if (existing !== undefined && resolution === 'replace') {
        const summary = summarize(archive, existing.id, savedAt);
        await storage.replace({ summary, archive: copy });
        return { status: 'saved', summary, replaced: true };
      }

      const taken = new Set(existingDisks.map((disk) => disk.id));
      let id = createId();
      while (taken.has(id)) id = createId();
      const summary = summarize(archive, id, savedAt);
      await storage.add({ summary, archive: copy });
      return { status: 'saved', summary, replaced: false };
    },

    async open(id) {
      const stored = await requireDisk(id);
      const verified = await readArchiveBlob(new Blob([stored.archive]), {
        probe: options.probe,
      });
      if (!verified.ok) return verified;
      return { ok: true, value: { summary: stored.summary, archive: verified.value } };
    },

    async exportArchive(id) {
      const stored = await requireDisk(id);
      return {
        summary: stored.summary,
        blob: new Blob([stored.archive], { type: 'application/zip' }),
      };
    },

    remove: (id) => storage.remove(id),
  };
}
