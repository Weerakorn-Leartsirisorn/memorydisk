import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installObjectUrlStubs } from '../../tests/objectUrlStubs';
import { MAX_DISK_BYTES } from '../core/constants';
import {
  downloadMemoryDisk,
  isExportableArchive,
  sanitizeDiskFilename,
} from './download';

let urls: ReturnType<typeof installObjectUrlStubs>;
let click: ReturnType<typeof vi.spyOn>;
let append: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  urls = installObjectUrlStubs();
  click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  append = vi.spyOn(document.body, 'append');
});

afterEach(() => {
  click.mockRestore();
  append.mockRestore();
  urls.restore();
});

function archive(byteSize: number) {
  return {
    byteSize,
    blob: new Blob([new Uint8Array(byteSize)], { type: 'application/zip' }),
  };
}

describe('download guard and filename', () => {
  it('sanitizes titles into a safe basename ending in .memorydisk', () => {
    expect(sanitizeDiskFilename('  Summer / 2026!  ')).toBe('Summer-2026.memorydisk');
    expect(sanitizeDiskFilename('../../etc/passwd')).toBe('etc-passwd.memorydisk');
    expect(sanitizeDiskFilename('😀😀')).toBe('memorydisk.memorydisk');
    expect(sanitizeDiskFilename('')).toBe('memorydisk.memorydisk');
  });

  it('accepts only a real in-capacity archive with matching sizes', () => {
    expect(isExportableArchive(archive(MAX_DISK_BYTES))).toBe(true);
    expect(isExportableArchive(archive(MAX_DISK_BYTES + 1))).toBe(false);
    expect(
      isExportableArchive({ byteSize: 10, blob: new Blob([new Uint8Array(11)]) }),
    ).toBe(false);
  });

  it('downloads through a real object URL and anchor, then revokes the URL', () => {
    const value = archive(128);
    expect(downloadMemoryDisk(value, 'My Trip')).toBe(true);

    expect(urls.create).toHaveBeenCalledWith(value.blob);
    const anchor = append.mock.calls[0]?.[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('My-Trip.memorydisk');
    expect(anchor.href).toMatch(/^blob:memorydisk-test-/);
    expect(click).toHaveBeenCalledTimes(1);
    expect(urls.revoke).toHaveBeenCalledWith(anchor.href);
    expect(document.body.contains(anchor)).toBe(false);
  });

  it('refuses an oversized archive without creating a URL or anchor', () => {
    expect(downloadMemoryDisk(archive(MAX_DISK_BYTES + 1), 'Too big')).toBe(false);
    expect(urls.create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });
});