import { useLibraryStore, type NoticeOrigin } from '../store/library';

/** Shows the latest library operation result for the screen that owns it. */
export function NoticeBanner({ origin }: { readonly origin: NoticeOrigin }) {
  const notice = useLibraryStore((state) => state.notice);
  if (notice === null || notice.origin !== origin) return null;

  const isError = notice.kind === 'error';
  return (
    <p
      role={isError ? 'alert' : 'status'}
      className={`bevel-in m-0 break-words bg-paper p-3 font-bold ${isError ? 'text-[#8a1c1c]' : ''}`}
      data-testid={isError ? 'library-error' : 'library-notice'}
    >
      {notice.text}
    </p>
  );
}
