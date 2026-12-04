import { MAX_DISK_BYTES } from '../core/constants';
import type { WrittenArchive } from '../core/writer';

/**
 * Conservative, path-safe download name. User text is never used as a path;
 * it is reduced to a short ASCII basename and always ends in .memorydisk.
 */
export function sanitizeDiskFilename(title: string): string {
  const base = title
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9 _-]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 64)
    .replace(/[-_.]+$/g, '');
  return `${base === '' ? 'memorydisk' : base}.memorydisk`;
}

/** Export guard re-checked at the moment the user asks for a download. */
export function isExportableArchive(
  archive: Pick<WrittenArchive, 'blob' | 'byteSize'>,
): boolean {
  return (
    Number.isSafeInteger(archive.byteSize) &&
    archive.byteSize >= 0 &&
    archive.byteSize <= MAX_DISK_BYTES &&
    archive.blob.size === archive.byteSize &&
    archive.blob.size <= MAX_DISK_BYTES
  );
}

/**
 * Starts a real browser download for a verified archive. Returns false
 * without creating a URL or anchor when the archive is not exportable.
 */
export function downloadMemoryDisk(
  archive: Pick<WrittenArchive, 'blob' | 'byteSize'>,
  title: string,
  ownerDocument: Document = document,
): boolean {
  if (!isExportableArchive(archive)) return false;

  const url = URL.createObjectURL(archive.blob);
  try {
    const anchor = ownerDocument.createElement('a');
    anchor.href = url;
    anchor.download = sanitizeDiskFilename(title);
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    ownerDocument.body.append(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}