import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { MAX_DISK_BYTES } from '../../src/core/constants';
import { writeMemoryDisk, type WriterInput } from '../../src/core/writer';
import { buildRawZip } from '../fixtures/rawZip';
import { padWebpToSize } from '../fixtures/webp';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests', 'fixtures', name));
const RED_WEBP = new Uint8Array(fixture('synthetic-red.webp'));
const HOSTILE_STORY = 'Line one\n<b>not bold</b> <script>window.__pwned = 1</script>\n<img src=x onerror="window.__pwned = 2">';

const IMPORT_LABEL = 'Import a .memorydisk file';

async function startDisk(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create disk' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue to import' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();
}

async function buildArchive(overrides: Partial<WriterInput> = {}): Promise<Buffer> {
  const result = await writeMemoryDisk({
    id: 'disk-e2e-001',
    title: 'Imported Disk',
    description: 'Built by the test harness.',
    color: '#69BEC8',
    createdAt: '2026-01-02T03:04:05.000Z',
    story: 'A short story.',
    images: [{ id: 'm1', bytes: RED_WEBP, caption: 'Red square' }],
    ...overrides,
  });
  if (!result.ok) throw new Error(`writer failed: ${result.error.code}`);
  return Buffer.from(result.value.bytes);
}

async function importFile(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.getByLabel(IMPORT_LABEL).setInputFiles({
    name,
    mimeType: 'application/octet-stream',
    buffer,
  });
}

async function gotoLibrary(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeVisible();
}

async function downloadVia(page: Page, click: () => Promise<void>): Promise<Buffer> {
  const downloadEvent = page.waitForEvent('download');
  await click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.memorydisk$/);
  const path = await download.path();
  if (path === null) throw new Error('Playwright did not save the download.');
  return readFileSync(path);
}

/** Creates a disk through the real UI, writes it, and returns the downloaded archive. */
async function createAndWrite(page: Page, title: string): Promise<Buffer> {
  await startDisk(page, title);
  await page
    .getByLabel('Choose JPEG, PNG, or WebP images')
    .setInputFiles([
      { name: 'bondi.png', mimeType: 'image/png', buffer: fixture('synthetic-bondi.png') },
      { name: 'bondi.jpg', mimeType: 'image/jpeg', buffer: fixture('synthetic-bondi.jpg') },
    ]);
  await expect(page.getByRole('img', { name: 'Preview of bondi.jpg' })).toBeVisible();
  await page.getByLabel('Description').fill('Library round trip.');
  await page.getByLabel('Story').fill(HOSTILE_STORY);
  await page.getByLabel('Caption for bondi.png').fill('First blue square');
  await page.getByRole('button', { name: 'Continue to writer' }).click();
  await page.getByRole('button', { name: 'Write to disk', exact: true }).click();
  await expect(page.getByTestId('write-stage')).toContainText('Ready', { timeout: 150_000 });
  return downloadVia(page, () => page.getByRole('button', { name: 'Download .memorydisk' }).click());
}

const formatBytes = (value: number) => value.toLocaleString('en-US');

test.beforeEach(async ({ page }) => {
  // The draft guard registers beforeunload; accept it so reloads can proceed.
  page.on('dialog', (dialog) => void dialog.accept());
});

test('create -> save -> reload -> view -> export -> delete -> import -> view, byte-identical, no network', async ({
  page,
  context,
}) => {
  const original = await createAndWrite(page, 'Library Trip');
  expect(original.byteLength).toBeLessThanOrEqual(MAX_DISK_BYTES);

  await page.getByRole('button', { name: 'Save to library' }).click();
  await expect(page.getByTestId('library-notice')).toContainText('Saved “Library Trip”');

  // Persistence across a real reload.
  await gotoLibrary(page);
  const row = page.getByTestId('disk-item');
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('disk-title')).toHaveText('Library Trip');
  await expect(row.getByTestId('disk-bytes')).toHaveText(formatBytes(original.byteLength));
  await expect(row.getByTestId('disk-percent')).toHaveText(
    `${((original.byteLength / MAX_DISK_BYTES) * 100).toFixed(2)}%`,
  );

  // Viewer works offline once the app is loaded and makes no network requests.
  const requests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('blob:') && !url.startsWith('data:')) requests.push(url);
  });
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Open Library Trip' }).click();
  await expect(page.getByTestId('viewer-title')).toHaveText('Library Trip');
  const images = page.getByTestId('viewer-images').getByRole('img');
  await expect(images).toHaveCount(2);
  for (const index of [0, 1]) {
    await expect
      .poll(() => images.nth(index).evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(8);
  }
  await expect(page.getByTestId('viewer-caption').first()).toHaveText('First blue square');
  await expect(page.getByTestId('viewer-description')).toHaveText('Library round trip.');

  // Story is plain text: markup is shown literally and never executed.
  const story = page.getByTestId('viewer-story');
  await expect(story).toHaveText(HOSTILE_STORY);
  await expect(story.locator('b, script, img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(requests).toEqual([]);
  await context.setOffline(false);

  // Export from the viewer is byte-identical to the originally written archive.
  const fromViewer = await downloadVia(page, () =>
    page.getByRole('button', { name: 'Export .memorydisk' }).click(),
  );
  expect(fromViewer.equals(original)).toBe(true);

  // Export from the library is byte-identical too.
  await page.getByRole('button', { name: 'Back to library' }).click();
  const fromLibrary = await downloadVia(page, () =>
    page.getByRole('button', { name: 'Export Library Trip' }).click(),
  );
  expect(fromLibrary.equals(original)).toBe(true);

  // Delete needs confirmation; keeping the disk changes nothing.
  await page.getByRole('button', { name: 'Delete Library Trip' }).click();
  await expect(page.getByTestId('delete-confirm')).toBeVisible();
  await page.getByRole('button', { name: 'Keep disk' }).click();
  await expect(row).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete Library Trip' }).click();
  await page.getByRole('button', { name: 'Confirm delete Library Trip' }).click();
  await expect(page.getByRole('heading', { name: 'No disks yet' })).toBeVisible();
  await gotoLibrary(page);
  await expect(page.getByRole('heading', { name: 'No disks yet' })).toBeVisible();

  // Import the exported file and view it again.
  await importFile(page, 'exported.memorydisk', fromLibrary);
  await expect(page.getByTestId('library-notice')).toContainText('Saved “Library Trip”');
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('disk-bytes')).toHaveText(formatBytes(original.byteLength));
  await page.getByRole('button', { name: 'Open Library Trip' }).click();
  await expect(page.getByTestId('viewer-images').getByRole('img')).toHaveCount(2);
  await expect(page.getByTestId('viewer-story')).toHaveText(HOSTILE_STORY);

  // Re-imported disk exports to the identical bytes.
  const reExported = await downloadVia(page, () =>
    page.getByRole('button', { name: 'Export .memorydisk' }).click(),
  );
  expect(reExported.equals(original)).toBe(true);

  console.log(`LIBRARY_MEASUREMENTS ${JSON.stringify({ archiveBytes: original.byteLength, percent: ((original.byteLength / MAX_DISK_BYTES) * 100).toFixed(2) })}`);
});

test('invalid, malicious and oversized imports show a readable error and leave the library unchanged', async ({
  page,
}) => {
  await gotoLibrary(page);
  const good = await buildArchive();
  await importFile(page, 'good.memorydisk', good);
  await expect(page.getByTestId('library-notice')).toContainText('Saved “Imported Disk”');
  const row = page.getByTestId('disk-item');
  await expect(row).toHaveCount(1);
  const sizeBefore = await row.getByTestId('disk-bytes').textContent();

  const zipOf = async (entries: Record<string, string | Uint8Array>) => {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(entries)) zip.file(name, data);
    return Buffer.from(await zip.generateAsync({ type: 'uint8array', compression: 'STORE' }));
  };
  const goodZip = await JSZip.loadAsync(good);
  const manifestText = await goodZip.file('manifest.json')!.async('string');

  const cases: Array<{ label: string; file: Buffer; message: RegExp }> = [
    { label: 'tiny text', file: Buffer.from('not a zip'), message: /too small/ },
    { label: 'plain text', file: Buffer.from('this is not a zip archive. '.repeat(20)), message: /not a ZIP archive/ },
    { label: 'oversized', file: Buffer.alloc(MAX_DISK_BYTES + 1, 1), message: /larger than the 1474560-byte/ },
    { label: 'truncated', file: good.subarray(0, good.length - 40), message: /not a ZIP archive|truncated|damaged/ },
    {
      label: 'path traversal',
      file: Buffer.from(
        buildRawZip([
          { name: 'manifest.json', data: Buffer.from(manifestText) },
          { name: 'story.md', data: Buffer.from('x') },
          { name: '../evil.txt', data: Buffer.from('x') },
        ]),
      ),
      message: /tries to leave its folder/,
    },
    {
      label: 'duplicate entry',
      file: Buffer.from(
        buildRawZip([
          { name: 'manifest.json', data: Buffer.from(manifestText) },
          { name: 'story.md', data: Buffer.from('x') },
          { name: 'story.md', data: Buffer.from('y') },
        ]),
      ),
      message: /duplicate entries/,
    },
    {
      label: 'invalid manifest schema',
      file: await zipOf({ 'manifest.json': '{"formatVersion":1}', 'story.md': 'x' }),
      message: /manifest is invalid/,
    },
    {
      label: 'non-WebP image bytes',
      file: await zipOf({
        'manifest.json': manifestText.replace(/"byteSize":\d+/, '"byteSize":9'),
        'story.md': 'A short story.',
        'images/001.webp': 'not webp!',
      }),
      message: /not a valid WebP/,
    },
  ];

  for (const testCase of cases) {
    await importFile(page, `${testCase.label}.memorydisk`, testCase.file);
    await expect(page.getByTestId('library-error'), testCase.label).toContainText(testCase.message);
    await expect(page.getByTestId('library-error')).toContainText('The library was not changed');
    await expect(row, testCase.label).toHaveCount(1);
    await expect(row.getByTestId('disk-bytes')).toHaveText(sizeBefore ?? '');
  }

  await gotoLibrary(page);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('disk-title')).toHaveText('Imported Disk');
});

test('a full 1,474,560-byte archive imports, shows 100.00% and exports identically', async ({
  page,
}) => {
  // Pad the WebP so the finished archive is exactly at capacity. Archive
  // overhead is constant for images of this magnitude, so measure it once.
  const withImage = (size: number, padding: number) =>
    buildArchive({
      description: 'x'.repeat(padding),
      images: [{ id: 'm1', bytes: padWebpToSize(size), caption: 'Full disk' }],
    });
  // The padded WebP must have an even size; a one-character note flips parity.
  const overheadAt = async (padding: number) =>
    (await withImage(1_000_000, padding)).byteLength - 1_000_000;
  const padding = (MAX_DISK_BYTES - (await overheadAt(0))) % 2 === 0 ? 0 : 1;
  const full = await withImage(MAX_DISK_BYTES - (await overheadAt(padding)), padding);  expect(full.byteLength).toBe(MAX_DISK_BYTES);

  await gotoLibrary(page);
  await importFile(page, 'full.memorydisk', full);
  const row = page.getByTestId('disk-item');
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('disk-bytes')).toHaveText('1,474,560');
  await expect(row.getByTestId('disk-percent')).toHaveText('100.00%');

  await gotoLibrary(page);
  const exported = await downloadVia(page, () =>
    page.getByRole('button', { name: 'Export Imported Disk' }).click(),
  );
  expect(exported.equals(full)).toBe(true);

  // One byte over is refused before parsing.
  await importFile(page, 'over.memorydisk', Buffer.concat([full, Buffer.from([0])]));
  await expect(page.getByTestId('library-error')).toContainText('larger than the 1474560-byte');
  await expect(row).toHaveCount(1);
});

test('importing a duplicate disk id asks before replacing or keeping both', async ({ page }) => {
  await gotoLibrary(page);
  const first = await buildArchive();
  await importFile(page, 'first.memorydisk', first);
  const row = page.getByTestId('disk-item');
  await expect(row).toHaveCount(1);

  // Same file again: nothing is written until the user decides.
  await importFile(page, 'again.memorydisk', first);
  const prompt = page.getByTestId('collision-prompt');
  await expect(prompt).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(row).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await expect(page.getByTestId('library-notice')).toContainText('existing disk was kept');

  // Keep both: two copies with distinct local entries.
  await importFile(page, 'again.memorydisk', first);
  await page.getByRole('button', { name: 'Keep both' }).click();
  await expect(row).toHaveCount(2);

  // Replace: an edited archive with the same disk id replaces one copy in place.
  const edited = await buildArchive({ title: 'Edited Disk' });
  await importFile(page, 'edited.memorydisk', edited);
  await page.getByRole('button', { name: 'Replace existing' }).click();
  await expect(page.getByTestId('library-notice')).toContainText('Replaced “Edited Disk”');
  await expect(row).toHaveCount(2);
  await expect(page.getByTestId('disk-title')).toHaveText(['Edited Disk', 'Imported Disk']);

  await gotoLibrary(page);
  await expect(row).toHaveCount(2);
});

test('library actions work from the keyboard', async ({ page }) => {
  await gotoLibrary(page);
  await importFile(page, 'kbd.memorydisk', await buildArchive({ title: 'Keyboard Disk' }));
  await expect(page.getByTestId('disk-item')).toHaveCount(1);

  const open = page.getByRole('button', { name: 'Open Keyboard Disk' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('viewer-title')).toHaveText('Keyboard Disk');

  const back = page.getByRole('button', { name: 'Back to library' });
  await back.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeVisible();

  const exportButton = page.getByRole('button', { name: 'Export Keyboard Disk' });
  const bytes = await downloadVia(page, async () => {
    await exportButton.focus();
    await page.keyboard.press('Enter');
  });
  expect(bytes.byteLength).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Delete Keyboard Disk' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Keep disk' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Confirm delete Keyboard Disk' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'No disks yet' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeFocused();
});

test.describe('storage failure', () => {
  test.beforeEach(async ({ page }) => {
    // Make the real browser's IndexedDB refuse writes the way a full disk would.
    await page.addInitScript(() => {
      IDBObjectStore.prototype.add = function add() {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      };
    });
  });

  test('reports the failure, keeps the library unchanged and still offers export', async ({ page }) => {
    const original = await createAndWrite(page, 'No Space');
    await page.getByRole('button', { name: 'Save to library' }).click();
    await expect(page.getByTestId('library-error')).toContainText('Browser storage is full');
    await expect(page.getByTestId('library-error')).toContainText('you can download it');

    const again = await downloadVia(page, () =>
      page.getByRole('button', { name: 'Download .memorydisk' }).click(),
    );
    expect(again.equals(original)).toBe(true);

    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByTestId('disk-item')).toHaveCount(0);

    await importFile(page, 'x.memorydisk', await buildArchive());
    await expect(page.getByTestId('library-error')).toContainText('Browser storage is full');
    await expect(page.getByTestId('library-error')).toContainText('The library was not changed');
    await expect(page.getByTestId('disk-item')).toHaveCount(0);
  });
});
