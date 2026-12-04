/**
 * Thin IndexedDB persistence for saved disks. Summaries and archive bytes
 * live in two object stores that are always written in ONE transaction, so a
 * disk is either fully saved or not saved at all. No library logic lives here
 * so it can be replaced by an in-memory implementation in unit tests.
 */

export interface DiskSummary {
  /** Unique local library id (distinct from the manifest id on purpose). */
  readonly id: string;
  /** The id stored inside the archive manifest. */
  readonly diskId: string;
  readonly title: string;
  readonly description: string;
  readonly color: string;
  /** Manifest creation time (ISO). */
  readonly createdAt: string;
  /** When this copy entered the library (ISO). */
  readonly savedAt: string;
  readonly memoryCount: number;
  /** Actual size of the stored archive in bytes. */
  readonly byteSize: number;
}

export interface StoredDisk {
  readonly summary: DiskSummary;
  /** The exact validated archive bytes. */
  readonly archive: ArrayBuffer;
}

export type StorageFailureKind = 'unavailable' | 'quota' | 'failed';

export class LibraryStorageError extends Error {
  readonly kind: StorageFailureKind;

  constructor(kind: StorageFailureKind, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'LibraryStorageError';
    this.kind = kind;
  }
}

export interface LibraryStorage {
  list(): Promise<DiskSummary[]>;
  get(id: string): Promise<StoredDisk | undefined>;
  /** Fails with a ConstraintError-style failure if the id already exists. */
  add(disk: StoredDisk): Promise<void>;
  /** Atomically replaces summary and archive for an existing id. */
  replace(disk: StoredDisk): Promise<void>;
  remove(id: string): Promise<void>;
}

const DB_NAME = 'memorydisk';
const DB_VERSION = 1;
const SUMMARIES = 'disks';
const ARCHIVES = 'archives';

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function toStorageError(error: unknown): LibraryStorageError {
  if (error instanceof LibraryStorageError) return error;
  const name = (error as { name?: string } | null)?.name;
  if (name === 'QuotaExceededError') {
    return new LibraryStorageError(
      'quota',
      'Browser storage is full. Export the disk to a file to keep it, or free up space.',
      error,
    );
  }
  return new LibraryStorageError(
    'failed',
    'The browser could not save to local storage. Export the disk to a file to keep it.',
    error,
  );
}

export function createIndexedDbStorage(): LibraryStorage {
  let connection: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (!isIndexedDbAvailable()) {
      return Promise.reject(
        new LibraryStorageError(
          'unavailable',
          'Local storage is not available in this browser. Export disks to files to keep them.',
        ),
      );
    }
    if (connection !== null) return connection;

    connection = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        reject(
          new LibraryStorageError(
            'unavailable',
            'Local storage is not available in this browser. Export disks to files to keep them.',
            error,
          ),
        );
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SUMMARIES)) {
          db.createObjectStore(SUMMARIES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(ARCHIVES)) {
          db.createObjectStore(ARCHIVES);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
      request.onerror = () =>
        reject(
          new LibraryStorageError(
            'unavailable',
            'Local storage could not be opened. Export disks to files to keep them.',
            request.error,
          ),
        );
      request.onblocked = () =>
        reject(
          new LibraryStorageError('unavailable', 'Local storage is blocked by another tab.'),
        );
    }).catch((error: unknown) => {
      connection = null;
      throw error;
    });
    return connection;
  }

  /** Runs `work` inside one transaction and resolves when it has fully committed. */
  async function transact<T>(
    mode: IDBTransactionMode,
    work: (stores: { summaries: IDBObjectStore; archives: IDBObjectStore }) => IDBRequest<T>,
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      let request: IDBRequest<T> | undefined;
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction([SUMMARIES, ARCHIVES], mode);
        request = work({
          summaries: transaction.objectStore(SUMMARIES),
          archives: transaction.objectStore(ARCHIVES),
        });
      } catch (error) {
        reject(toStorageError(error));
        return;
      }
      transaction.oncomplete = () => resolve(request?.result as T);
      transaction.onabort = () => reject(toStorageError(transaction.error ?? request?.error));
      transaction.onerror = () => reject(toStorageError(transaction.error ?? request?.error));
    });
  }

  function writeDisk(method: 'add' | 'put', disk: StoredDisk): Promise<void> {
    return transact('readwrite', ({ summaries, archives }) => {
      // A failed write aborts the whole transaction, so there is no state
      // where a summary exists without its archive.
      summaries[method](disk.summary);
      return archives[method](disk.archive, disk.summary.id) as unknown as IDBRequest<void>;
    }).then(() => undefined);
  }

  return {
    async list() {
      const rows = await transact('readonly', ({ summaries }) => summaries.getAll());
      return (rows as DiskSummary[]).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    },

    async get(id) {
      const db = await open();
      return new Promise<StoredDisk | undefined>((resolve, reject) => {
        try {
          const transaction = db.transaction([SUMMARIES, ARCHIVES], 'readonly');
          const summaryRequest = transaction.objectStore(SUMMARIES).get(id);
          const archiveRequest = transaction.objectStore(ARCHIVES).get(id);
          transaction.oncomplete = () => {
            const summary = summaryRequest.result as DiskSummary | undefined;
            const archive = archiveRequest.result as ArrayBuffer | undefined;
            resolve(
              summary === undefined || archive === undefined ? undefined : { summary, archive },
            );
          };
          transaction.onerror = transaction.onabort = () =>
            reject(toStorageError(transaction.error));
        } catch (error) {
          reject(toStorageError(error));
        }
      });
    },

    add: (disk) => writeDisk('add', disk),
    replace: (disk) => writeDisk('put', disk),

    remove(id) {
      return transact('readwrite', ({ summaries, archives }) => {
        summaries.delete(id);
        return archives.delete(id);
      }).then(() => undefined);
    },
  };
}
