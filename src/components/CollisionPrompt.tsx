import { useEffect, useRef } from 'react';
import { formatByteCount } from '../core/disk';
import { useLibraryStore, type NoticeOrigin } from '../store/library';

/**
 * Shown when a disk with the same ID is already saved. Nothing is written
 * until the user chooses; the safe default (cancel) receives focus.
 */
export function CollisionPrompt({ origin }: { readonly origin: NoticeOrigin }) {
  const pending = useLibraryStore((state) => state.pending);
  const busy = useLibraryStore((state) => state.busy);
  const resolve = useLibraryStore((state) => state.resolveCollision);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const active = pending !== null && pending.origin === origin;

  useEffect(() => {
    // Buttons are disabled while a save is running, so wait until it settles.
    if (active && !busy) cancelRef.current?.focus();
  }, [active, busy]);

  if (!active) return null;

  return (
    <section
      role="alertdialog"
      aria-labelledby="collision-heading"
      aria-describedby="collision-body"
      className="bevel-in space-y-3 bg-paper p-4"
      data-testid="collision-prompt"
    >
      <h2 id="collision-heading" className="m-0 text-lg font-bold">
        This disk is already in your library
      </h2>
      <p id="collision-body" className="m-0 break-words">
        “{pending.existing.title}” ({formatByteCount(pending.existing.byteSize)} bytes) has the
        same disk ID as the incoming “{pending.archive.manifest.title}” (
        {formatByteCount(pending.archive.bytes.byteLength)} bytes). Nothing has been changed yet.
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void resolve('replace')}
        >
          Replace existing
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void resolve('keep-both')}
        >
          Keep both
        </button>
        <button
          ref={cancelRef}
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void resolve('cancel')}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
