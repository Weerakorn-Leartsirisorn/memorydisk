import { useEffect, useState } from 'react';
import { CapacityMeter } from '../../components/CapacityMeter';
import { NoticeBanner } from '../../components/NoticeBanner';
import { createObjectUrl, revokeObjectUrl } from '../../adapters/objectUrls';
import type { OpenedDisk } from '../../adapters/libraryService';
import { useLibraryStore } from '../../store/library';
import { useWorkflowStore } from '../../store/workflow';

function imageBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: 'image/webp' });
}

/** Object URLs for the viewed images. Revoked when the disk changes or the screen closes. */
function useImageUrls(opened: OpenedDisk | null): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    if (opened === null) {
      setUrls(new Map());
      return;
    }
    const created = new Map<string, string>();
    for (const image of opened.archive.images) {
      created.set(image.id, createObjectUrl(imageBlob(image.bytes)));
    }
    setUrls(created);
    return () => {
      for (const url of created.values()) revokeObjectUrl(url);
    };
  }, [opened]);

  return urls;
}

export function ViewerScreen() {
  const opened = useLibraryStore((state) => state.viewing);
  const exportDisk = useLibraryStore((state) => state.exportDisk);
  const navigate = useWorkflowStore((state) => state.navigate);
  const urls = useImageUrls(opened);

  if (opened === null) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h1 className="m-0 text-2xl font-bold">Viewer</h1>
        <p className="m-0">
          No disk is open. Open a saved disk from your library, or import a .memorydisk file there.
        </p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('library')}>
          Go to library
        </button>
      </div>
    );
  }

  const { summary, archive } = opened;
  const { manifest, story, images } = archive;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="m-0 break-words text-2xl font-bold" data-testid="viewer-title">
          {manifest.title}
        </h1>
        <p className="m-0 mt-1 text-sm text-ink-soft">
          Created <time dateTime={manifest.createdAt}>{new Date(manifest.createdAt).toLocaleDateString()}</time>
          {' · '}
          {images.length} {images.length === 1 ? 'photo' : 'photos'} · Disk ID{' '}
          <code className="break-all">{manifest.id}</code>
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn btn-primary" onClick={() => void exportDisk(summary.id)}>
          Export .memorydisk
        </button>
        <button type="button" className="btn" onClick={() => navigate('library')}>
          Back to library
        </button>
      </div>

      <NoticeBanner origin="library" />

      <CapacityMeter bytes={archive.bytes.byteLength} label="Capacity used by this disk" />

      {manifest.description !== '' ? (
        <section aria-labelledby="notes-heading" className="space-y-1">
          <h2 id="notes-heading" className="m-0 text-lg font-bold">
            Notes
          </h2>
          <p className="m-0 whitespace-pre-wrap break-words" data-testid="viewer-description">
            {manifest.description}
          </p>
        </section>
      ) : null}

      <section aria-labelledby="photos-heading" className="space-y-2">
        <h2 id="photos-heading" className="m-0 text-lg font-bold">
          Photos
        </h2>
        {images.length === 0 ? (
          <p className="m-0">This is a notes-only disk. There are no photos.</p>
        ) : (
          <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2" data-testid="viewer-images">
            {images.map((image, index) => {
              const url = urls.get(image.id);
              const label = image.caption === '' ? `Memory ${index + 1}` : image.caption;
              return (
                <li key={image.id} className="bevel-in min-w-0 space-y-2 bg-paper p-2">
                  <figure className="m-0 space-y-1">
                    {url === undefined ? (
                      <p className="m-0 text-sm">Preparing photo…</p>
                    ) : (
                      <img
                        src={url}
                        alt={label}
                        width={image.width}
                        height={image.height}
                        className="h-48 w-full bg-silver-light object-contain"
                      />
                    )}
                    <figcaption className="m-0 break-words text-sm" data-testid="viewer-caption">
                      {image.caption === '' ? 'No caption.' : image.caption}
                    </figcaption>
                  </figure>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="story-heading" className="space-y-1">
        <h2 id="story-heading" className="m-0 text-lg font-bold">
          Story
        </h2>
        {story.trim() === '' ? (
          <p className="m-0">No story.</p>
        ) : (
          <pre
            className="bevel-in m-0 overflow-x-auto whitespace-pre-wrap break-words bg-paper p-3 font-[inherit]"
            data-testid="viewer-story"
          >
            {story}
          </pre>
        )}
        <p className="m-0 text-sm text-ink-soft">
          Shown as plain text. Archive files are not encrypted.
        </p>
      </section>
    </div>
  );
}
