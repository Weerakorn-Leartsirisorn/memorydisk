import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  CAPTION_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  STORY_MAX_LENGTH,
} from '../../core/constants';
import { formatByteCount } from '../../core/disk';
import {
  draftTotals,
  MAX_SOURCE_PIXELS,
  type ImageDecoder,
  type ImportProgress,
  type ImportRejection,
} from '../../core/importer';
import { codePointLength } from '../../core/text';
import { useWorkflowStore } from '../../store/workflow';

interface LimitedTextareaProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly limit: number;
  readonly rows: number;
  readonly onCommit: (value: string) => boolean;
}

/** Keeps invalid text local so the last valid draft value is never corrupted. */
function LimitedTextarea({
  id,
  label,
  value,
  limit,
  rows,
  onCommit,
}: LimitedTextareaProps) {
  const [localValue, setLocalValue] = useState(value);
  const count = codePointLength(localValue);
  const tooLong = count > limit;
  const errorId = `${id}-error`;
  const counterId = `${id}-counter`;

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  function onChange(next: string) {
    setLocalValue(next);
    if (codePointLength(next) <= limit) onCommit(next);
  }

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block font-bold">
        {label}
      </label>
      <textarea
        id={id}
        className="field resize-y"
        rows={rows}
        value={localValue}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={tooLong ? true : undefined}
        aria-describedby={tooLong ? `${counterId} ${errorId}` : counterId}
      />
      <p id={counterId} className="m-0 text-sm text-ink-soft">
        {count} / {limit} characters
      </p>
      {tooLong ? (
        <p id={errorId} role="alert" className="m-0 text-sm font-bold text-[#8a1c1c]">
          {label} must be at most {limit} characters.
        </p>
      ) : null}
    </div>
  );
}

const ACCEPT = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';

export function ImportScreen({ decoder }: { readonly decoder?: ImageDecoder } = {}) {
  const draft = useWorkflowStore((state) => state.draft);
  const addImportBatch = useWorkflowStore((state) => state.addImportBatch);
  const updateDescription = useWorkflowStore((state) => state.updateDescription);
  const updateStory = useWorkflowStore((state) => state.updateStory);
  const updateCaption = useWorkflowStore((state) => state.updateCaption);
  const toggleSelected = useWorkflowStore((state) => state.toggleSelected);
  const togglePinned = useWorkflowStore((state) => state.togglePinned);
  const moveMemory = useWorkflowStore((state) => state.moveMemory);
  const removeMemory = useWorkflowStore((state) => state.removeMemory);
  const navigate = useWorkflowStore((state) => state.navigate);

  const [isImporting, setIsImporting] = useState(false);
  const [isCanceling, setIsCanceling] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [rejections, setRejections] = useState<readonly ImportRejection[]>([]);
  const [status, setStatus] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  async function runImport(fileList: readonly File[]) {
    if (draft === null || fileList.length === 0 || isImporting) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsImporting(true);
    setIsCanceling(false);
    setProgress(null);
    setRejections([]);
    setStatus(`Checking 0 of ${fileList.length}`);

    try {
      const result = await addImportBatch(fileList, {
        decoder,
        signal: controller.signal,
        onProgress: (next) => {
          if (!mountedRef.current) return;
          setProgress(next);
          setStatus(
            `${next.phase === 'decoding' ? 'Decoding' : 'Checking'} ${next.index} of ${next.total}`,
          );
        },
      });

      if (!mountedRef.current) return;
      setRejections(result.rejected);
      if (result.canceled) {
        setStatus('Import canceled. Previously imported images are unchanged.');
      } else if (result.accepted.length === 0) {
        setStatus('No images were added. See the file messages below.');
      } else {
        setStatus(
          `Added ${result.accepted.length} ${result.accepted.length === 1 ? 'image' : 'images'} to the draft.`,
        );
      }
    } catch {
      if (!mountedRef.current) return;
      setStatus('The import could not be completed. Previously imported images are unchanged.');
    } finally {
      if (mountedRef.current) {
        setIsImporting(false);
        setIsCanceling(false);
        setProgress(null);
        abortRef.current = null;
      }
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (isImporting || draft === null) return;
    void runImport(Array.from(event.dataTransfer.files));
  }

  function onCancel() {
    if (abortRef.current === null) return;
    setIsCanceling(true);
    setStatus('Canceling import…');
    abortRef.current.abort();
  }

  if (draft === null) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h1 className="m-0 text-2xl font-bold">Import memories</h1>
        <p className="m-0">Create a disk before importing photos or notes.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('create')}>
          Create disk
        </button>
      </div>
    );
  }

  const totals = draftTotals(draft);

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="m-0 text-2xl font-bold">Import memories</h1>
        <p className="m-0 mt-1 text-ink-soft" data-testid="draft-summary">
          Draft: <strong>{draft.title}</strong>. Originals stay on your device and are never
          changed.
        </p>
      </div>

      <section aria-labelledby="add-images-heading" className="space-y-3">
        <h2 id="add-images-heading" className="m-0 text-lg font-bold">
          Add images
        </h2>
        <div
          className="bevel-in space-y-2 bg-paper p-3"
          role="group"
          aria-label="Image file drop zone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={onDrop}
          aria-busy={isImporting}
        >
          <label htmlFor="memory-files" className="font-bold">
            Choose JPEG, PNG, or WebP images
          </label>
          <input
            id="memory-files"
            className="field"
            type="file"
            accept={ACCEPT}
            multiple
            disabled={isImporting}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              void runImport(files);
            }}
          />
          <p className="m-0 text-sm text-ink-soft">
            Or drag and drop files here. Up to 50 images, 20 MiB each, 100 MiB total, 24
            megapixels each.
          </p>
        </div>

        {isImporting ? (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn" onClick={onCancel} disabled={isCanceling}>
              {isCanceling ? 'Canceling…' : 'Cancel import'}
            </button>
            <span className="text-sm" aria-hidden="true">
              {progress === null
                ? 'Preparing…'
                : `${progress.phase === 'decoding' ? 'Decoding' : 'Checking'} ${progress.index} of ${progress.total}`}
            </span>
          </div>
        ) : null}

        <div aria-live="polite" aria-atomic="true" className="min-h-6 text-sm">
          {status}
        </div>

        {rejections.length > 0 ? (
          <div className="space-y-1">
            <h3 className="m-0 text-base font-bold">Some files were not added</h3>
            <ul className="m-0 list-disc space-y-1 pl-5" role="alert">
              {rejections.map((rejection, index) => (
                <li key={`${rejection.fileName}-${index}`}>
                  <strong>{rejection.fileName}</strong>: {rejection.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="notes-heading" className="space-y-3">
        <h2 id="notes-heading" className="m-0 text-lg font-bold">
          Notes
        </h2>
        <LimitedTextarea
          id="disk-description"
          label="Description"
          value={draft.description}
          limit={DESCRIPTION_MAX_LENGTH}
          rows={3}
          onCommit={updateDescription}
        />
        <LimitedTextarea
          id="disk-story"
          label="Story"
          value={draft.story}
          limit={STORY_MAX_LENGTH}
          rows={6}
          onCommit={updateStory}
        />
      </section>

      <section aria-labelledby="draft-images-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="draft-images-heading" className="m-0 text-lg font-bold">
            Draft images
          </h2>
          <p className="m-0 text-sm">
            {totals.count} of 50 source images · {formatByteCount(totals.byteSize)} bytes
          </p>
        </div>
        <p className="m-0" data-testid="selected-count">
          {totals.selectedCount} of {totals.count} selected for the disk.
        </p>

        {draft.memories.length === 0 ? (
          <p className="bevel-in m-0 bg-paper p-3">
            No images yet. You can still write a notes-only disk, or add photos above.
          </p>
        ) : (
          <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 sm:gap-4">
            {draft.memories.map((memory, index) => {
              const pinNoteId = `pin-note-${memory.id}`;
              const name = memory.file.name;
              return (
                <li key={memory.id} className="bevel-in space-y-3 bg-paper p-3">
                  <div className="flex items-start gap-3 sm:flex-col">
                    <img
                      src={memory.previewUrl}
                      alt={`Preview of ${name}`}
                      className="h-24 w-24 shrink-0 bg-silver-light object-contain sm:h-40 sm:w-full"
                    />
                    <div className="min-w-0 space-y-1">
                      <h3 className="m-0 break-words text-base font-bold">{name}</h3>
                      <p className="m-0 text-sm text-ink-soft">
                        {memory.width} × {memory.height} pixels ·{' '}
                        {formatByteCount(memory.byteSize)} bytes · {memory.format.toUpperCase()}
                      </p>
                    </div>
                  </div>

                  <LimitedTextarea
                    id={`caption-${memory.id}`}
                    label={`Caption for ${name}`}
                    value={memory.caption}
                    limit={CAPTION_MAX_LENGTH}
                    rows={2}
                    onCommit={(value) => updateCaption(memory.id, value)}
                  />

                  <div className="flex flex-wrap gap-2">
                    <label className="flex min-h-10 items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        checked={memory.selected}
                        disabled={memory.pinned}
                        onChange={() => toggleSelected(memory.id)}
                        aria-describedby={memory.pinned ? pinNoteId : undefined}
                      />
                      <span>
                        <span aria-hidden="true">Include in disk</span>
                        <span className="sr-only">Include {name} in disk</span>
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn"
                      aria-pressed={memory.pinned}
                      aria-label={`${memory.pinned ? 'Unpin' : 'Pin'} ${name}`}
                      onClick={() => togglePinned(memory.id)}
                    >
                      {memory.pinned ? 'Unpin' : 'Pin'}
                    </button>
                  </div>
                  {memory.pinned ? (
                    <p id={pinNoteId} className="m-0 text-sm text-ink-soft">
                      Pinned images always stay selected.
                    </p>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Move ${name} up`}
                      disabled={index === 0}
                      onClick={() => moveMemory(memory.id, -1)}
                    >
                      <span aria-hidden="true">↑</span> Up
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Move ${name} down`}
                      disabled={index === draft.memories.length - 1}
                      onClick={() => moveMemory(memory.id, 1)}
                    >
                      <span aria-hidden="true">↓</span> Down
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Remove ${name}`}
                      onClick={() => removeMemory(memory.id)}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn btn-primary" onClick={() => navigate('write')}>
          Continue to writer
        </button>
        <button type="button" className="btn" onClick={() => navigate('curate')}>
          Optional AI review
        </button>
      </div>
      <p className="m-0 text-sm text-ink-soft">
        Manual selection works without AI. Final image compression happens in the writer; this
        draft shows original source sizes. Pixel limit: {MAX_SOURCE_PIXELS.toLocaleString('en-US')}{' '}
        per image.
      </p>
    </div>
  );
}
