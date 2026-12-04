import { create } from 'zustand';
import { describeReadError, type VerifiedArchive } from '../adapters/archiveReader';
import { downloadMemoryDisk } from '../adapters/download';
import { createLibraryService, type LibraryService, type OpenedDisk } from '../adapters/libraryService';
import {
  LibraryStorageError,
  createIndexedDbStorage,
  isIndexedDbAvailable,
  type DiskSummary,
} from '../adapters/libraryStorage';
import { formatByteCount } from '../core/disk';
import { useWorkflowStore } from './workflow';

export type LibraryStatus = 'loading' | 'ready' | 'unavailable' | 'error';
export type NoticeOrigin = 'library' | 'writer';

export interface LibraryNotice {
  readonly kind: 'success' | 'error';
  readonly text: string;
  /** Which screen should show this message. */
  readonly origin: NoticeOrigin;
}

export interface PendingCollision {
  readonly origin: NoticeOrigin;
  readonly archive: VerifiedArchive;
  readonly existing: DiskSummary;
}

export interface LibraryState {
  status: LibraryStatus;
  statusMessage: string;
  disks: readonly DiskSummary[];
  notice: LibraryNotice | null;
  pending: PendingCollision | null;
  busy: boolean;
  viewing: OpenedDisk | null;
  load: () => Promise<void>;
  /** Validates a Blob/File with the safe reader, then saves it. */
  saveBlob: (blob: Blob, origin: NoticeOrigin) => Promise<void>;
  resolveCollision: (choice: 'replace' | 'keep-both' | 'cancel') => Promise<void>;
  removeDisk: (id: string) => Promise<void>;
  exportDisk: (id: string) => Promise<void>;
  openDisk: (id: string) => Promise<void>;
  clearNotice: (origin?: NoticeOrigin) => void;
}

let service: LibraryService | null = null;

function getService(): LibraryService {
  service ??= createLibraryService({ storage: createIndexedDbStorage() });
  return service;
}

/** Test seam: inject a service backed by another storage. Pass null to reset. */
export function setLibraryService(next: LibraryService | null): void {
  service = next;
}

export function createInitialLibraryState() {
  const available = isIndexedDbAvailable();
  return {
    status: (available ? 'loading' : 'unavailable') as LibraryStatus,
    statusMessage: available
      ? ''
      : 'Local storage is not available in this browser. Export disks to files to keep them.',
    disks: [] as readonly DiskSummary[],
    notice: null as LibraryNotice | null,
    pending: null as PendingCollision | null,
    busy: false,
    viewing: null as OpenedDisk | null,
  };
}

function messageOf(error: unknown): string {
  if (error instanceof LibraryStorageError) return error.message;
  return 'Something went wrong while using local storage.';
}

function requestPersistence(): void {
  // Best effort; browsers may refuse and that is fine.
  try {
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch {
    // ignore
  }
}

export const useLibraryStore = create<LibraryState>()((set, get) => {
  async function refresh(): Promise<void> {
    set({ disks: await getService().list(), status: 'ready', statusMessage: '' });
  }

  async function persist(
    archive: VerifiedArchive,
    origin: NoticeOrigin,
    resolution?: 'replace' | 'keep-both',
  ): Promise<void> {
    const title = archive.manifest.title;
    try {
      const outcome = await getService().save(archive, resolution);
      if (outcome.status === 'collision') {
        set({
          pending: { origin, archive, existing: outcome.existing },
          notice: null,
        });
        return;
      }
      requestPersistence();
      await refresh();
      if (origin === 'writer') useWorkflowStore.getState().markArchiveSaved();
      const verb = outcome.replaced ? 'Replaced' : 'Saved';
      set({
        pending: null,
        notice: {
          kind: 'success',
          origin,
          text: `${verb} “${title}” in the library (${formatByteCount(outcome.summary.byteSize)} bytes).`,
        },
      });
    } catch (error) {
      set({
        pending: null,
        notice: {
          kind: 'error',
          origin,
          text:
            origin === 'writer'
              ? `${messageOf(error)} The verified archive is still here, so you can download it.`
              : `${messageOf(error)} The library was not changed.`,
        },
      });
    }
  }

  return {
    ...createInitialLibraryState(),

    clearNotice: (origin) => {
      const notice = get().notice;
      if (notice !== null && (origin === undefined || notice.origin === origin)) {
        set({ notice: null });
      }
    },

    load: async () => {
      if (!isIndexedDbAvailable()) {
        set({ status: 'unavailable', statusMessage: createInitialLibraryState().statusMessage });
        return;
      }
      try {
        await refresh();
      } catch (error) {
        set({ status: 'error', statusMessage: messageOf(error) });
      }
    },

    saveBlob: async (blob, origin) => {
      if (get().busy) return;
      set({ busy: true, notice: null, pending: null });
      try {
        const verified = await getService().verify(blob);
        if (!verified.ok) {
          set({
            notice: {
              kind: 'error',
              origin,
              text: `${describeReadError(verified.error)} The library was not changed.`,
            },
          });
          return;
        }
        await persist(verified.value, origin);
      } finally {
        set({ busy: false });
      }
    },

    resolveCollision: async (choice) => {
      const pending = get().pending;
      if (pending === null || get().busy) return;
      if (choice === 'cancel') {
        set({
          pending: null,
          notice: {
            kind: 'success',
            origin: pending.origin,
            text: 'Nothing was saved. The existing disk was kept.',
          },
        });
        return;
      }
      set({ busy: true });
      try {
        await persist(pending.archive, pending.origin, choice);
      } finally {
        set({ busy: false });
      }
    },

    removeDisk: async (id) => {
      if (get().busy) return;
      set({ busy: true });
      try {
        const title = get().disks.find((disk) => disk.id === id)?.title ?? 'Disk';
        await getService().remove(id);
        if (get().viewing?.summary.id === id) set({ viewing: null });
        await refresh();
        set({
          notice: { kind: 'success', origin: 'library', text: `Deleted “${title}” from this browser.` },
        });
      } catch (error) {
        set({
          notice: { kind: 'error', origin: 'library', text: `${messageOf(error)} Nothing was deleted.` },
        });
      } finally {
        set({ busy: false });
      }
    },

    exportDisk: async (id) => {
      try {
        const { summary, blob } = await getService().exportArchive(id);
        const started = downloadMemoryDisk({ blob, byteSize: blob.size }, summary.title);
        set({
          notice: started
            ? {
                kind: 'success',
                origin: 'library',
                text: `Exported “${summary.title}” (${formatByteCount(blob.size)} bytes).`,
              }
            : {
                kind: 'error',
                origin: 'library',
                text: 'This disk is larger than the format allows and cannot be exported.',
              },
        });
      } catch (error) {
        set({ notice: { kind: 'error', origin: 'library', text: messageOf(error) } });
      }
    },

    openDisk: async (id) => {
      if (get().busy) return;
      set({ busy: true });
      try {
        const opened = await getService().open(id);
        if (!opened.ok) {
          set({
            notice: {
              kind: 'error',
              origin: 'library',
              text: `This saved disk could not be opened. ${describeReadError(opened.error)}`,
            },
          });
          return;
        }
        set({ viewing: opened.value, notice: null });
        useWorkflowStore.getState().navigate('view');
      } catch (error) {
        set({ notice: { kind: 'error', origin: 'library', text: messageOf(error) } });
      } finally {
        set({ busy: false });
      }
    },
  };
});
