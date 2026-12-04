import { FloppyDisk } from '../../components/FloppyDisk';
import { HISTORICAL_CAPACITY_LABEL, MAX_DISK_BYTES } from '../../core/constants';
import { formatByteCount } from '../../core/disk';
import { useWorkflowStore } from '../../store/workflow';

/**
 * Library screen. Saved-disk persistence arrives in a later task, so this
 * shows the empty state only; no disks are invented.
 */
export function LibraryScreen() {
  const navigate = useWorkflowStore((state) => state.navigate);

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="m-0 text-2xl font-bold">My Disks</h1>
        <p className="m-0 mt-1 text-ink-soft">Make memories worth saving.</p>
      </div>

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

      <section aria-labelledby="capacity-heading" className="space-y-2">
        <h2 id="capacity-heading" className="m-0 text-lg font-bold">
          Capacity
        </h2>
        <p className="m-0">
          Every disk holds exactly{' '}
          <strong>{formatByteCount(MAX_DISK_BYTES)} bytes</strong>, including all archive overhead.
          &ldquo;{HISTORICAL_CAPACITY_LABEL}&rdquo; is the historical floppy label, not the real
          limit.
        </p>
        <p className="m-0 text-ink-soft">
          Disks are kept in this browser&rsquo;s storage, which is best-effort and can be cleared.
          Export a disk file to keep a backup.
        </p>
      </section>
    </div>
  );
}
