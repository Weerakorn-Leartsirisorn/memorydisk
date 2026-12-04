import { useEffect, useState } from 'react';
import { createObjectUrl, revokeObjectUrl } from '../../adapters/objectUrls';
import { downloadMemoryDisk, isExportableArchive } from '../../adapters/download';
import {
  COMPRESSION_LADDER,
  type CompressionStage,
  type CompressionSuccess,
  type EncodedImage,
  type ImageEncoder,
} from '../../core/compression';
import { MAX_DISK_BYTES } from '../../core/constants';
import { formatByteCount } from '../../core/disk';
import { FloppyDisk } from '../../components/FloppyDisk';
import { CollisionPrompt } from '../../components/CollisionPrompt';
import { NoticeBanner } from '../../components/NoticeBanner';
import { useLibraryStore } from '../../store/library';
import { useWorkflowStore, type WriterSession } from '../../store/workflow';

export interface WriterScreenProps {
  /** Test seam; production uses the real browser WebP encoder. */
  readonly encoder?: ImageEncoder;
}

interface PreviewImage {
  readonly id: string;
  readonly url: string;
  readonly caption: string;
}

function stageText(stage: CompressionStage | null): string {
  if (stage === null) return 'Preparing…';
  switch (stage.type) {
    case 'validating':
      return 'Validating draft…';
    case 'encoding':
      return `Encoding pass ${stage.pass}: image ${stage.imageIndex} of ${stage.imageCount}…`;
    case 'packaging':
      return `Packaging pass ${stage.pass}…`;
    case 'verifying':
      return `Verifying pass ${stage.pass}…`;
    case 'ready':
      return 'Ready. The archive is complete and within capacity.';
    case 'error':
      return 'Writing stopped before a complete archive was produced.';
    case 'canceled':
      return 'Writing canceled. No new archive was produced.';
  }
}

function capacityPercent(bytes: number): string {
  return `${((bytes / MAX_DISK_BYTES) * 100).toFixed(2)}%`;
}

function webpBlob(bytes: Uint8Array): Blob {
  // Copy into a fresh ArrayBuffer-backed view so Blob never sees a
  // SharedArrayBuffer-backed view.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: 'image/webp' });
}

function useEncodedPreviews(
  result: CompressionSuccess | null,
  status: WriterSession['status'],
): readonly PreviewImage[] {
  const [previews, setPreviews] = useState<readonly PreviewImage[]>([]);

  useEffect(() => {
    if (result === null || (status !== 'ready' && status !== 'canceled')) {
      setPreviews([]);
      return;
    }

    const next = result.encodedImages.map((image) => ({
      id: image.id,
      url: createObjectUrl(webpBlob(image.bytes)),
      caption:
        result.source.images.find((source) => source.id === image.id)?.caption ?? '',
    }));
    setPreviews(next);

    return () => {
      for (const preview of next) revokeObjectUrl(preview.url);
    };
  }, [result, status]);

  return previews;
}

function CompressedImages({
  images,
  captions,
}: {
  readonly images: readonly EncodedImage[];
  readonly captions: ReadonlyMap<string, string>;
}) {
  if (images.length === 0) {
    return <p className="m-0">No images in this archive.</p>;
  }

  return (
    <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2" data-testid="compressed-images">
      {images.map((image, index) => {
        const caption = captions.get(image.id) ?? '';
        return (
          <li key={image.id} className="bevel-in min-w-0 space-y-1 bg-paper p-2">
            <p className="m-0 break-words font-bold">
              {caption === '' ? `Memory ${index + 1}` : caption}
            </p>
            <p className="m-0 text-sm" data-testid="encoded-image-size">
              {formatByteCount(image.byteSize)} bytes · {image.width} × {image.height} pixels
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function PassHistory({ passes }: { readonly passes: WriterSession['passes'] }) {
  if (passes.length === 0) return null;
  return (
    <section aria-labelledby="pass-history-heading" className="space-y-2">
      <h2 id="pass-history-heading" className="m-0 text-lg font-bold">
        Compression passes
      </h2>
      <ol className="m-0 list-decimal space-y-1 pl-6" data-testid="pass-history">
        {passes.map((record) => (
          <li key={record.pass.index} data-testid="pass-record">
            Pass {record.pass.index + 1}: {record.pass.maxEdge}px, quality{' '}
            {record.pass.quality.toFixed(2)} —{' '}
            {record.status === 'success' ? (
              <strong>fit at {formatByteCount(record.archiveBytes ?? 0)} bytes</strong>
            ) : record.status === 'capacity-exceeded' ? (
              <span>
                {formatByteCount(record.archiveBytes ?? 0)} bytes (over by{' '}
                {formatByteCount(record.overBy ?? 0)})
              </span>
            ) : (
              <span>{record.status === 'invalid-output' ? 'invalid image output' : 'failed'}</span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

const STAGE_STEPS = [
  { type: 'validating', label: 'Validate draft' },
  { type: 'encoding', label: 'Encode images' },
  { type: 'packaging', label: 'Package archive' },
  { type: 'verifying', label: 'Verify size and format' },
] as const;

function stageState(
  step: (typeof STAGE_STEPS)[number]['type'],
  stage: CompressionStage | null,
): 'done' | 'active' | 'todo' {
  if (stage === null) return 'todo';
  const order = STAGE_STEPS.findIndex((item) => item.type === step);
  const current = STAGE_STEPS.findIndex((item) => item.type === stage.type);
  if (current < 0) return 'todo';
  if (order < current) return 'done';
  return order === current ? 'active' : 'todo';
}

/**
 * Live view of the real write. Every value comes from the compression engine:
 * the current stage, the image being encoded, and archive sizes already measured.
 */
function WritingPanel({ writer, color }: { readonly writer: WriterSession; readonly color: string }) {
  const stage = writer.stage;
  const encoding = stage?.type === 'encoding' ? stage : null;
  const imageCount = encoding?.imageCount ?? 0;
  const imagesDone =
    encoding !== null
      ? encoding.imageIndex - 1
      : stage?.type === 'packaging' || stage?.type === 'verifying'
        ? imageCount
        : 0;
  const lastMeasured = [...writer.passes].reverse().find((record) => record.archiveBytes !== null);

  return (
    <section
      aria-labelledby="writing-heading"
      className="bevel-in space-y-3 bg-paper p-4"
      data-testid="writing-panel"
    >
      <div className="flex items-center gap-4">
        <FloppyDisk color={color} className="drive-spin h-16 w-16 shrink-0" />
        <div className="min-w-0">
          <h2 id="writing-heading" className="m-0 text-lg font-bold">
            Writing to disk
          </h2>
          <p className="m-0 text-sm text-ink-soft">
            Real work, measured as it happens. The archive is only offered once it is complete and
            within {formatByteCount(MAX_DISK_BYTES)} bytes.
          </p>
        </div>
      </div>

      <ol className="stage-list m-0 list-none space-y-1 p-0" aria-label="Writing stages">
        {STAGE_STEPS.map((step) => {
          const state = stageState(step.type, stage);
          return (
            <li key={step.type} data-state={state} className="flex items-center gap-2">
              <span aria-hidden="true" className="inline-block w-5 text-center">
                {state === 'done' ? '\u2713' : state === 'active' ? '\u25B6' : '\u00B7'}
              </span>
              <span>
                {step.label}
                {state === 'active' ? <span className="sr-only"> (in progress)</span> : null}
              </span>
            </li>
          );
        })}
      </ol>

      {imageCount > 0 ? (
        <div className="space-y-1">
          <p className="m-0 text-sm">
            Images encoded in this pass: {imagesDone} of {imageCount}
          </p>
          <progress
            className="meter meter-grape"
            max={imageCount}
            value={imagesDone}
            aria-label="Images encoded in this pass"
            data-testid="encode-progress"
          />
        </div>
      ) : null}

      {lastMeasured !== undefined && lastMeasured.archiveBytes !== null ? (
        <div className="space-y-1">
          <p className="m-0 text-sm" data-testid="last-measured">
            Last measured archive: {formatByteCount(lastMeasured.archiveBytes)} bytes (
            {capacityPercent(lastMeasured.archiveBytes)} of {formatByteCount(MAX_DISK_BYTES)})
          </p>
          <progress
            className="meter"
            max={MAX_DISK_BYTES}
            value={Math.min(lastMeasured.archiveBytes, MAX_DISK_BYTES)}
            aria-label="Last measured archive size"
          />
        </div>
      ) : null}
    </section>
  );
}

function ArchiveResult({
  result,
  status,
  downloadError,
  onDownload,
  onSave,
  saving,
}: {
  readonly result: CompressionSuccess;
  readonly status: WriterSession['status'];
  readonly downloadError: string;
  readonly onDownload: () => void;
  readonly onSave: () => void;
  readonly saving: boolean;
}) {
  const { archive, pass, encodedImages, originalSelectedBytes } = result;
  const exportable = isExportableArchive(archive);

  return (
    <section aria-labelledby="archive-heading" className="space-y-3" data-testid="archive-result">
      <div className="capacity-hero space-y-2 p-4">
        <h2 id="archive-heading" className="m-0 text-lg font-bold">
          {status === 'ready' ? 'Verified archive' : 'Previous verified archive'}
        </h2>
        <p className="m-0" data-testid="final-byte-size">
          Final archive:{' '}
          <strong className="capacity-number text-2xl" data-testid="final-byte-value">
            {formatByteCount(archive.byteSize)}
          </strong>{' '}
          bytes (<span data-testid="capacity-percent">{capacityPercent(archive.byteSize)}</span> of{' '}
          {formatByteCount(MAX_DISK_BYTES)} bytes)
        </p>
        <progress
          className="meter"
          max={MAX_DISK_BYTES}
          value={archive.byteSize}
          aria-label="Archive capacity used"
          data-testid="capacity-meter"
        >
          {capacityPercent(archive.byteSize)}
        </progress>
        <p className="m-0 text-sm text-ink-soft">
          {formatByteCount(MAX_DISK_BYTES - archive.byteSize)} bytes free on this 1.44 MB disk.
        </p>
      </div>
      <p className="m-0 text-sm text-ink-soft">
        Original selected source: {formatByteCount(originalSelectedBytes)} bytes. Final size is
        measured from the real archive, not an estimate.
      </p>
      <p className="m-0" data-testid="successful-settings">
        Settings: {pass.maxEdge}px longest edge, WebP quality {pass.quality.toFixed(2)}.
      </p>

      <h3 className="m-0 text-base font-bold">Compressed image sizes</h3>
      <CompressedImages
        images={encodedImages}
        captions={new Map(result.source.images.map((image) => [image.id, image.caption]))}
      />

      <h3 className="m-0 text-base font-bold">Preview</h3>
      {encodedImages.length === 0 ? (
        <p className="m-0" data-testid="notes-only-preview">
          This is a notes-only disk. There are no images to preview.
        </p>
      ) : (
        <PreviewFigures result={result} />
      )}

      {exportable ? (
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" onClick={onDownload}>
            Download .memorydisk
          </button>
          <button type="button" className="btn" onClick={onSave} disabled={saving}>
            Save to library
          </button>
        </div>
      ) : (
        <p role="alert" className="m-0 font-bold text-[#8a1c1c]">
          This archive is not within capacity and cannot be downloaded.
        </p>
      )}
      {downloadError !== '' ? (
        <p role="alert" className="m-0 font-bold text-[#8a1c1c]" data-testid="download-error">
          {downloadError}
        </p>
      ) : null}
    </section>
  );
}

function PreviewFigures({ result }: { readonly result: CompressionSuccess }) {
  const previews = useEncodedPreviews(result, 'ready');
  return (
    <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2" data-testid="archive-preview">
      {result.encodedImages.map((image, index) => {
        const preview = previews.find((item) => item.id === image.id);
        const caption =
          result.source.images.find((source) => source.id === image.id)?.caption ?? '';
        return (
          <li key={image.id} className="bevel-in min-w-0 space-y-2 bg-paper p-2">
            <figure className="m-0 space-y-1">
              {preview === undefined ? (
                <p className="m-0 text-sm">Preparing preview…</p>
              ) : (
                <img
                  src={preview.url}
                  alt={caption === '' ? `Memory ${index + 1}` : caption}
                  className="h-40 w-full bg-silver-light object-contain"
                />
              )}
              <figcaption className="m-0 break-words text-sm">
                {caption === '' ? 'No caption.' : caption}
              </figcaption>
            </figure>
          </li>
        );
      })}
    </ul>
  );
}

export function WriterScreen({ encoder }: WriterScreenProps = {}) {
  const draft = useWorkflowStore((state) => state.draft);
  const writer = useWorkflowStore((state) => state.writer);
  const startWrite = useWorkflowStore((state) => state.startWrite);
  const cancelWrite = useWorkflowStore((state) => state.cancelWrite);
  const navigate = useWorkflowStore((state) => state.navigate);
  const saveBlob = useLibraryStore((state) => state.saveBlob);
  const clearNotice = useLibraryStore((state) => state.clearNotice);
  const saving = useLibraryStore((state) => state.busy);
  const savedNotice = useLibraryStore((state) => state.notice);
  const markArchiveSaved = useWorkflowStore((state) => state.markArchiveSaved);
  const [downloadError, setDownloadError] = useState('');

  if (draft === null) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h1 className="m-0 text-2xl font-bold">Write to disk</h1>
        <p className="m-0">Create a disk before writing an archive.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('create')}>
          Create disk
        </button>
      </div>
    );
  }

  const selected = draft.memories.filter((memory) => memory.selected || memory.pinned);
  const selectedSourceBytes = selected.reduce((sum, memory) => sum + memory.byteSize, 0);
  const running = writer.status === 'running';
  const result = writer.result;
  const showResult =
    result !== null &&
    (writer.status === 'ready' ||
      writer.status === 'canceled' ||
      writer.status === 'error');

  function onSave() {
    if (result === null) return;
    // The exact archive Blob is re-read and validated by the safe reader first.
    void saveBlob(result.archive.blob, 'writer');
  }

  function onWrite() {
    setDownloadError('');
    clearNotice('writer');
    void startWrite(encoder === undefined ? {} : { encoder });
  }

  function onDownload() {
    if (result === null) return;
    setDownloadError('');
    const downloaded = downloadMemoryDisk(result.archive, draft?.title ?? 'memorydisk');
    if (!downloaded) {
      setDownloadError(
        'This archive is no longer within capacity, so nothing was downloaded. Write it again.',
      );
      return;
    }
    // The user now holds a file for exactly this draft revision.
    markArchiveSaved();
  }

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="m-0 text-2xl font-bold">Write to disk</h1>
        <p className="m-0 mt-1 break-words text-ink-soft" data-testid="writer-draft-summary">
          Draft: <strong>{draft.title}</strong> · {selected.length}{' '}
          {selected.length === 1 ? 'image' : 'images'} selected ·{' '}
          {formatByteCount(selectedSourceBytes)} original source bytes
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onWrite}
          disabled={running}
        >
          {writer.status === 'ready' ? 'Write again' : 'Write to disk'}
        </button>
        {running ? (
          <button type="button" className="btn" onClick={cancelWrite}>
            Cancel writing
          </button>
        ) : null}
        <button type="button" className="btn" onClick={() => navigate('import')}>
          Back to import
        </button>
      </div>

      <p className="m-0 text-sm" role="status" aria-live="polite" data-testid="write-stage">
        {writer.status === 'idle' ? 'Not written yet.' : stageText(writer.stage)}
      </p>

      {running && writer.currentPass !== null ? (
        <p className="m-0 text-sm" data-testid="current-pass">
          Pass {writer.currentPass} of {COMPRESSION_LADDER.length}
        </p>
      ) : null}

      {running ? <WritingPanel writer={writer} color={draft.color} /> : null}

      {writer.status === 'idle' ? (
        <p className="bevel-in m-0 bg-paper p-3 text-ink-soft">
          Writing encodes your selected images to WebP, packs everything into one archive, and
          measures its real size. Nothing leaves your device.
        </p>
      ) : null}

      {writer.status === 'error' && writer.error !== null ? (
        <section
          aria-labelledby="write-error-heading"
          className="bevel-in space-y-2 bg-paper p-3"
          role="alert"
        >
          <h2 id="write-error-heading" className="m-0 text-lg font-bold">
            {writer.error.reason === 'capacity-exceeded'
              ? 'This disk is over capacity'
              : 'The disk could not be written'}
          </h2>
          {writer.error.reason === 'capacity-exceeded' ? (
            <>
              <p className="m-0" data-testid="over-capacity-message">
                All {COMPRESSION_LADDER.length} passes were measured. The smallest archive was{' '}
                <strong>{formatByteCount(writer.error.smallestArchiveBytes ?? 0)} bytes</strong>,{' '}
                {formatByteCount(writer.error.overBy ?? 0)} bytes over the{' '}
                {formatByteCount(MAX_DISK_BYTES)}-byte limit. The last pass produced{' '}
                {formatByteCount(writer.error.lastArchiveBytes ?? 0)} bytes.
              </p>
              <p className="m-0">
                No image was removed. Go back to import to remove images yourself, shorten notes,
                or unpin images you no longer need.
              </p>
            </>
          ) : (
            <p className="m-0">{writer.error.message}</p>
          )}
        </section>
      ) : null}

      {writer.status === 'canceled' ? (
        <p className="m-0 bevel-in bg-paper p-3" role="status">
          Writing canceled. {result === null ? 'No archive was produced.' : 'The previous verified archive is still available.'}
        </p>
      ) : null}

      {showResult && result !== null ? (
        <ArchiveResult
          result={result}
          status={writer.status}
          downloadError={downloadError}
          onDownload={onDownload}
          onSave={onSave}
          saving={saving}
        />
      ) : null}

      <NoticeBanner origin="writer" />
      <CollisionPrompt origin="writer" />
      {savedNotice?.origin === 'writer' && savedNotice.kind === 'success' ? (
        <button type="button" className="btn" onClick={() => navigate('library')}>
          Go to library
        </button>
      ) : null}

      <PassHistory passes={writer.passes} />
    </div>
  );
}