import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Provenance: all images in this folder are synthetic and non-sensitive.
 * - synthetic-bondi.png / .jpg: 8x8 solid Bondi Blue (#69BEC8) pixels,
 *   generated locally with System.Drawing; no photo or metadata is embedded.
 * - synthetic-red.webp: the existing 1x1 lossless red libwebp fixture from
 *   ./webp.ts, written to disk for future browser-decode coverage.
 *
 * The binary files may be reused by Playwright tests. They contain no
 * personal information, remote URLs, or original user files.
 */
function fixturePath(name: string): string {
  return resolve(process.cwd(), 'tests', 'fixtures', name);
}

export function imageFixture(name: 'jpeg' | 'png' | 'webp'): File {
  const info = {
    jpeg: { file: 'synthetic-bondi.jpg', type: 'image/jpeg' },
    png: { file: 'synthetic-bondi.png', type: 'image/png' },
    webp: { file: 'synthetic-red.webp', type: 'image/webp' },
  }[name];
  const bytes = new Uint8Array(readFileSync(fixturePath(info.file)));
  return new File([bytes], info.file, { type: info.type });
}

export const IMAGE_FIXTURE_HEADERS = {
  jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0x00]),
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  webp: new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]),
  gif: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
} as const;
