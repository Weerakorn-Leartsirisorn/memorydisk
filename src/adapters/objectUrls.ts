/**
 * Single owner for browser object URLs used by drafts and decode fallbacks.
 * Revocation is idempotent so removal, replacement and unmount cleanup can
 * safely overlap without revoking another live item's URL.
 */
const liveUrls = new Set<string>();

export function createObjectUrl(blob: Blob): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Object URLs are not supported in this browser.');
  }
  const url = URL.createObjectURL(blob);
  liveUrls.add(url);
  return url;
}

export function revokeObjectUrl(url: string): void {
  if (!liveUrls.delete(url)) return;
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export function revokeAllObjectUrls(): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const url of liveUrls) URL.revokeObjectURL(url);
  }
  liveUrls.clear();
}

/** Test/diagnostic helper; not part of the workflow. */
export function liveObjectUrlCount(): number {
  return liveUrls.size;
}
