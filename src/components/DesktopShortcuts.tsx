import { FloppyDisk } from './FloppyDisk';
import { DEFAULT_DISK_COLOR } from '../core/disk';
import { useWorkflowStore } from '../store/workflow';

/** Desktop icons, visible on wide screens only. The taskbar covers small screens. */
export function DesktopShortcuts() {
  const navigate = useWorkflowStore((state) => state.navigate);

  return (
    <nav aria-label="Desktop shortcuts" className="hidden w-28 shrink-0 md:block">
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        <li>
          <button
            type="button"
            className="flex w-full cursor-pointer flex-col items-center gap-1 border-0 bg-transparent p-1 text-center text-sm font-bold text-white"
            onClick={() => navigate('library')}
          >
            <FloppyDisk color="#ffffff" className="floppy-hover h-14 w-14" />
            <span className="bg-navy px-1">My Disks</span>
          </button>
        </li>
        <li>
          <button
            type="button"
            className="flex w-full cursor-pointer flex-col items-center gap-1 border-0 bg-transparent p-1 text-center text-sm font-bold text-white"
            onClick={() => navigate('create')}
          >
            <FloppyDisk color={DEFAULT_DISK_COLOR} className="floppy-hover h-14 w-14" />
            <span className="bg-navy px-1">New Disk</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}
