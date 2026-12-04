import { useEffect, useRef, type ReactNode } from 'react';
import { DesktopShortcuts } from '../components/DesktopShortcuts';
import { Taskbar } from '../components/Taskbar';
import { WindowFrame } from '../components/WindowFrame';
import { CreateDiskScreen } from '../features/disk/CreateDiskScreen';
import { LibraryScreen } from '../features/disk/LibraryScreen';
import { CuratorScreen } from '../features/curator/CuratorScreen';
import { ImportScreen } from '../features/importer/ImportScreen';
import { ViewerScreen } from '../features/viewer/ViewerScreen';
import { WriterScreen } from '../features/writer/WriterScreen';
import { revokeAllObjectUrls } from '../adapters/objectUrls';
import type { ImageEncoder } from '../core/compression';
import type { ImageDecoder } from '../core/importer';
import { stepLabel, useWorkflowStore, type StepId } from '../store/workflow';

interface AppProps {
  /** Test seam for browser image decoding; production uses the browser adapter. */
  readonly importDecoder?: ImageDecoder;
  /** Test seam for browser WebP encoding; production uses the browser adapter. */
  readonly writerEncoder?: ImageEncoder;
}

const SCREENS: Record<StepId, (props: AppProps) => ReactNode> = {
  library: () => <LibraryScreen />,
  create: () => <CreateDiskScreen />,
  import: ({ importDecoder }) => <ImportScreen decoder={importDecoder} />,
  curate: () => <CuratorScreen />,
  write: ({ writerEncoder }) => <WriterScreen encoder={writerEncoder} />,
  view: () => <ViewerScreen />,
};

export function App({ importDecoder, writerEncoder }: AppProps = {}) {
  const step = useWorkflowStore((state) => state.step);
  const announcement = useWorkflowStore((state) => state.announcement);
  const draft = useWorkflowStore((state) => state.draft);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

  const hasUnsavedDraft =
    draft !== null &&
    (draft.memories.length > 0 ||
      draft.description.trim() !== '' ||
      draft.story.trim() !== '');

  // Moving to a new screen keeps the draft; leaving/reloading the page does not.
  useEffect(() => {
    if (!hasUnsavedDraft) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedDraft]);

  // The app owns draft preview URLs. Release them on final unmount.
  useEffect(() => () => revokeAllObjectUrls(), []);

  // Move keyboard focus to the new screen after navigation, but not on first load.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [step]);

  return (
    <div className="desktop-bg flex min-h-dvh flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:bg-paper focus:p-2 focus:font-bold"
      >
        Skip to main content
      </a>

      <div className="flex flex-1 gap-6 p-0 md:p-6">
        <DesktopShortcuts />
        <div className="flex min-w-0 flex-1 md:justify-center md:self-start">
          <WindowFrame title={stepLabel(step)}>
            <main id="main-content" ref={mainRef} tabIndex={-1}>
              {SCREENS[step]({ importDecoder, writerEncoder })}
            </main>
          </WindowFrame>
        </div>
      </div>

      <Taskbar />

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}
