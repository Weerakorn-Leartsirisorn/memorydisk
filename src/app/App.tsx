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
import { stepLabel, useWorkflowStore, type StepId } from '../store/workflow';

const SCREENS: Record<StepId, () => ReactNode> = {
  library: () => <LibraryScreen />,
  create: () => <CreateDiskScreen />,
  import: () => <ImportScreen />,
  curate: () => <CuratorScreen />,
  write: () => <WriterScreen />,
  view: () => <ViewerScreen />,
};

export function App() {
  const step = useWorkflowStore((state) => state.step);
  const announcement = useWorkflowStore((state) => state.announcement);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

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
              {SCREENS[step]()}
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
