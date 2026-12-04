import { useEffect, useRef, useState, type DragEvent } from 'react';
import { CapacityMeter } from '../../components/CapacityMeter';
import { CollisionPrompt } from '../../components/CollisionPrompt';
import { FloppyDisk } from '../../components/FloppyDisk';
import { NoticeBanner } from '../../components/NoticeBanner';
import type { DiskSummary } from '../../adapters/libraryStorage';
import { HISTORICAL_CAPACITY_LABEL, MAX_DISK_BYTES } from '../../core/constants';
import { formatByteCount } from '../../core/disk';
import { useLibraryStore } from '../../store/library';
import { useWorkflowStore } from '../../store/workflow';

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function DiskRow({
  disk,
  busy,
  confirming,
  onConfirm,
  onCancelConfirm,
}: {
  readonly disk: DiskSummary;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly onConfirm: (id: string | null) => void;
  readonly onCancelConfirm: () => void;
}) {
  const openDisk = useLibraryStore((state) => state.openDisk);
  const exportDisk = useLibraryStore((state) => state.exportDisk);
  const removeDisk = useLibraryStore((state) => state.removeDisk);
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  return (
    <li
      className="bevel-in flex flex-wrap items-start gap-4 bg-paper p-3"
      data-testid="disk-item"
    >
      <FloppyDisk color={disk.color} className="h-16 w-16 shrink-0" />
      <div className="min-w-0 flex-1 basis-56 space-y-2">
        <h3 className="m-0 break-words text-lg font-bold" data-testid="disk-title">
          {disk.title}
        </h3>
        <p className="m-0 text-sm text-ink-soft">
          Created <time dateTime={disk.createdAt}>{formatDate(disk.createdAt)}</time> ·{' '}
          {disk.memoryCount} {disk.memoryCount === 1 ? 'photo' : 'photos'}
        </p>
        <CapacityMeter bytes={disk.byteSize} label={`Capacity used by ${disk.title}`} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          aria-label={`Open ${disk.title}`}
          onClick={() => void openDisk(disk.id)}
        >
          Open
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`Export ${disk.title}`}
          onClick={() => void exportDisk(disk.id)}
        >
          Export
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          aria-label={`Delete ${disk.title}`}
          onClick={() => onConfirm(disk.id)}
        >
          Delete
        </button>
      </div>
      {confirming ? (
        <div
          role="alertdialog"
          aria-label={`Confirm deleting ${disk.title}`}
          className="bevel-out w-full space-y-2 bg-silver p-3"
          data-testid="delete-confirm"
        >
          <p className="m-0 break-words font-bold">
            Delete “{disk.title}” from this browser? This cannot be undone. Export it first if you
            need a backup.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn"
              disabled={busy}
              aria-label={`Confirm delete ${disk.title}`}
              onClick={() => {
                onCancelConfirm();
                void removeDisk(disk.id);
              }}
            >
              Delete disk
            </button>
            <button ref={keepRef} type="button" className="btn btn-primary" onClick={onCancelConfirm}>
              Keep disk
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function LibraryScreen() {
  const navigate = useWorkflowStore((state) => state.navigate);
  const status = useLibraryStore((state) => state.status);
  const statusMessage = useLibraryStore((state) => state.statusMessage);
  const disks = useLibraryStore((state) => state.disks);
  const busy = useLibraryStore((state) => state.busy);
  const load = useLibraryStore((state) => state.load);
  const saveBlob = useLibraryStore((state) => state.saveBlob);
  const clearNotice = useLibraryStore((state) => state.clearNotice);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hadDisks = useRef(false);

  useEffect(() => {
    void load();
  }, [load]);

  // Stale messages from other screens should not greet the user here.
  useEffect(() => () => clearNotice('library'), [clearNotice]);

  // A removed row takes keyboard focus with it; move it somewhere stable.
  useEffect(() => {
    if (confirmId === null && hadDisks.current && disks.length === 0) headingRef.current?.focus();
    hadDisks.current = disks.length > 0;
  }, [confirmId, disks.length]);

  function onImport(file: File | undefined) {
    if (file === undefined) return;
    setConfirmId(null);
    void saveBlob(file, 'library');
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    onImport(event.dataTransfer.files[0]);
  }

  const showEmpty = status !== 'loading' && disks.length === 0;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 ref={headingRef} tabIndex={-1} className="m-0 text-2xl font-bold">
          My Disks
        </h1>
        <p className="m-0 mt-1 text-ink-soft">Make memories worth saving.</p>
      </div>

      <section
        aria-labelledby="capacity-heading"
        className="capacity-hero flex flex-wrap items-center gap-4 p-4"
      >
        <FloppyDisk color="#69BEC8" className="disk-insert h-20 w-20 shrink-0" />
        <div className="min-w-0 flex-1 basis-60">
          <h2 id="capacity-heading" className="m-0 text-sm font-bold uppercase tracking-wide text-ink-soft">
            Capacity of every disk
          </h2>
          <p className="capacity-number m-0 text-3xl font-extrabold sm:text-4xl">
            <strong>{formatByteCount(MAX_DISK_BYTES)} bytes</strong>
          </p>
          <p className="m-0 mt-1 text-ink-soft">
            Exactly this many, including all archive overhead. &ldquo;{HISTORICAL_CAPACITY_LABEL}
            &rdquo; is the historical floppy label, not the real limit.
          </p>
        </div>
      </section>
      <NoticeBanner origin="library" />
      <CollisionPrompt origin="library" />

      {status === 'error' ? (
        <p role="alert" className="bevel-in m-0 bg-paper p-3 font-bold text-[#8a1c1c]" data-testid="library-load-error">
          {statusMessage} Your saved disks could not be listed.
        </p>
      ) : null}
      {status === 'unavailable' ? (
        <p className="bevel-in m-0 bg-paper p-3" data-testid="storage-unavailable">
          {statusMessage}
        </p>
      ) : null}

      <div
        role="group"
        aria-label="Disk file drop zone"
        className="bevel-in space-y-2 bg-silver-light p-3"
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
        aria-busy={busy}
      >
        <label htmlFor="import-disk-file" className="font-bold">
          Import a .memorydisk file
        </label>
        <input
          id="import-disk-file"
          className="field"
          type="file"
          accept=".memorydisk,application/zip"
          disabled={busy}
          onChange={(event) => {
            onImport(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
        <p className="m-0 text-sm text-ink-soft">
          Or drop a file here. Files are checked before anything is saved. Nothing is uploaded.
        </p>
      </div>

      {status === 'loading' ? (
        <p className="m-0" role="status">
          Loading your disks…
        </p>
      ) : null}

      {disks.length > 0 ? (
        <section aria-labelledby="saved-heading" className="space-y-3">
          <h2 id="saved-heading" className="m-0 text-lg font-bold">
            Saved disks ({disks.length})
          </h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="disk-list">
            {disks.map((disk) => (
              <DiskRow
                key={disk.id}
                disk={disk}
                busy={busy}
                confirming={confirmId === disk.id}
                onConfirm={setConfirmId}
                onCancelConfirm={() => setConfirmId(null)}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {showEmpty ? (
        <section
          aria-labelledby="empty-heading"
          className="bevel-in flex flex-col items-center gap-4 bg-paper p-6 text-center"
        >
          <FloppyDisk color="#A58CDA" className="h-32 w-32" />
          <h2 id="empty-heading" className="m-0 text-xl font-bold">
            No disks yet
          </h2>
          <p className="m-0 max-w-prose">
            Create a disk, add the photos and notes that matter most, then write them to a single
            portable file.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('create')}>
            Create disk
          </button>
        </section>
      ) : (
        <div>
          <button type="button" className="btn" onClick={() => navigate('create')}>
            Create disk
          </button>
        </div>
      )}

      <section aria-labelledby="storage-heading" className="space-y-1">
        <h2 id="storage-heading" className="m-0 text-lg font-bold">
          Where your disks live
        </h2>
        <p className="m-0 text-ink-soft">
          Disks are kept in this browser&rsquo;s storage, which is best-effort and can be cleared.
          Export a disk file to keep a backup. Disk files are not encrypted: anyone who has the
          file can read it.
        </p>
      </section>    </div>
  );
}
