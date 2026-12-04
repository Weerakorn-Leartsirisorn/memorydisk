import type { ReactNode } from 'react';
import { FloppyDisk } from './FloppyDisk';

interface WindowFrameProps {
  /** Short screen name shown in the title bar. */
  title: string;
  children: ReactNode;
}

/** Classic window chrome: title bar plus a bordered body. Has no fake window controls. */
export function WindowFrame({ title, children }: WindowFrameProps) {
  return (
    <div className="window-chrome bevel-out w-full max-w-4xl p-1">
      <header className="titlebar flex items-center gap-2 px-2 py-1">
        <FloppyDisk color="#ffffff" className="h-5 w-5 shrink-0" />
        <p className="m-0 truncate text-sm font-bold">MemoryDisk &mdash; {title}</p>
      </header>
      <div className="bevel-in mt-1 bg-silver-light">{children}</div>
    </div>
  );
}
