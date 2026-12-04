import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { targetDimensions } from '../../src/core/compression';
import { MAX_DISK_BYTES } from '../../src/core/constants';

const TITLE = 'Synthetic Summer';
const STORY = '# Synthetic story\n\nGenerated noise, no personal data.';

async function startDisk(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create disk' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue to import' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();
}

async function uploadBuffer(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles(file);
}

async function generateNoisePng(
  page: Page,
  size: { width: number; height: number } = { width: 1600, height: 1200 },
): Promise<Buffer> {
  const dataUrl = await page.evaluate(async ({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('No 2D context for synthetic image.');

    let seed = 0x12345678;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const image = context.createImageData(width, height);
    for (let index = 0; index < image.data.length; index += 4) {
      image.data[index] = Math.floor(random() * 256);
      image.data[index + 1] = Math.floor(random() * 256);
      image.data[index + 2] = Math.floor(random() * 256);
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result === null ? reject(new Error('PNG export failed.')) : resolve(result)),
        'image/png',
      );
    });

    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(String(reader.result)), { once: true });
      reader.addEventListener('error', () => reject(new Error('FileReader failed.')), {
        once: true,
      });
      reader.readAsDataURL(blob);
    });
  }, size);

  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Buffer.from(base64, 'base64');
}

async function writeAndMeasure(page: Page): Promise<{ bytes: number; passes: number }> {
  await page.getByRole('button', { name: 'Write to disk', exact: true }).click();
  await expect(page.getByTestId('write-stage')).toContainText('Ready', { timeout: 150_000 });
  const bytes = Number(
    ((await page.getByTestId('final-byte-value').textContent()) ?? '').replace(/[^0-9]/g, ''),
  );
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(MAX_DISK_BYTES);
  await expect(page.getByTestId('capacity-percent')).toHaveText(
    `${((bytes / MAX_DISK_BYTES) * 100).toFixed(2)}%`,
  );
  const passes = await page.getByTestId('pass-record').count();
  expect(passes).toBeGreaterThanOrEqual(1);
  expect(passes).toBeLessThanOrEqual(7);
  return { bytes, passes };
}

async function downloadArchive(page: Page): Promise<Buffer> {
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .memorydisk' }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.memorydisk$/);
  const path = await download.path();
  if (path === null) throw new Error('Playwright did not save the download.');
  return readFileSync(path);
}

async function decodeWebpInPage(page: Page, bytes: Uint8Array): Promise<{
  width: number;
  height: number;
}> {
  return page.evaluate(async (input) => {
    const copy = new Uint8Array(input);
    const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/webp' }));
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dimensions;
  }, Array.from(bytes));
}

test('manual path encodes, packages, measures, exports, and reopens a real archive', async ({
  page,
}) => {
  const original = await generateNoisePng(page);
  await startDisk(page, TITLE);
  await uploadBuffer(page, {
    name: 'synthetic-noise.png',
    mimeType: 'image/png',
    buffer: original,
  });

  await expect(page.getByText(/1600 × 1200 pixels/)).toBeVisible();
  await expect(
    page.getByRole('img', { name: 'Preview of synthetic-noise.png' }),
  ).toBeVisible();
  await page.getByLabel('Description').fill('Deterministic synthetic noise.');
  await page.getByLabel('Story').fill(STORY);
  await page.getByLabel('Caption for synthetic-noise.png').fill('Noise study');

  // Manual path: no AI review required.
  await page.getByRole('button', { name: 'Continue to writer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeVisible();

  const { bytes, passes } = await writeAndMeasure(page);
  const settingsText = (await page.getByTestId('successful-settings').textContent()) ?? '';
  const maxEdge = Number(/Settings: (\d+)px/.exec(settingsText)?.[1] ?? '0');
  expect(maxEdge).toBeGreaterThan(0);

  const archiveBytes = await downloadArchive(page);
  expect(archiveBytes.byteLength).toBe(bytes);
  expect(archiveBytes.byteLength).toBeLessThanOrEqual(MAX_DISK_BYTES);

  const zip = await JSZip.loadAsync(archiveBytes);
  expect(Object.keys(zip.files).sort()).toEqual([
    'images/001.webp',
    'manifest.json',
    'story.md',
  ]);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  expect(manifest).toMatchObject({
    formatVersion: 1,
    title: TITLE,
    description: 'Deterministic synthetic noise.',
    capacityBytes: MAX_DISK_BYTES,
    storyPath: 'story.md',
  });
  expect(manifest.memories).toHaveLength(1);
  expect(manifest.memories[0]).toMatchObject({
    id: expect.any(String),
    path: 'images/001.webp',
    caption: 'Noise study',
  });
  expect(await zip.file('story.md')!.async('string')).toBe(STORY);

  const imageBytes = await zip.file('images/001.webp')!.async('uint8array');
  const dimensions = await decodeWebpInPage(page, imageBytes);
  const expected = targetDimensions(1600, 1200, maxEdge);
  expect(dimensions).toEqual({ width: expected.width, height: expected.height });
  expect(Math.max(dimensions.width, dimensions.height)).toBeLessThanOrEqual(1280);

  const measurement = {
    originalImageBytes: original.byteLength,
    finalArchiveBytes: archiveBytes.byteLength,
    passesUsed: passes,
    maxEdge,
    exportedWebp: dimensions,
  };
  console.log(`MEASUREMENTS ${JSON.stringify(measurement)}`);
  await test.info().attach('measurements.json', {
    body: JSON.stringify(measurement, null, 2),
    contentType: 'application/json',
  });
});

test('a tiny 8x8 source is written without upscaling', async ({ page }) => {
  const original = readFileSync(resolve(process.cwd(), 'tests', 'fixtures', 'synthetic-bondi.png'));
  await startDisk(page, 'Tiny fixture');
  await uploadBuffer(page, {
    name: 'tiny.png',
    mimeType: 'image/png',
    buffer: original,
  });
  await expect(page.getByText(/8 × 8 pixels/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue to writer' }).click();

  const { bytes, passes } = await writeAndMeasure(page);
  await expect(page.getByTestId('successful-settings')).toContainText('1280px longest edge');

  const archiveBytes = await downloadArchive(page);
  const zip = await JSZip.loadAsync(archiveBytes);
  const imageBytes = await zip.file('images/001.webp')!.async('uint8array');
  const dimensions = await decodeWebpInPage(page, imageBytes);
  expect(dimensions).toEqual({ width: 8, height: 8 });

  const measurement = {
    originalImageBytes: original.byteLength,
    finalArchiveBytes: bytes,
    passesUsed: passes,
    exportedWebp: dimensions,
  };
  console.log(`MEASUREMENTS ${JSON.stringify(measurement)}`);
  await test.info().attach('tiny-measurements.json', {
    body: JSON.stringify(measurement, null, 2),
    contentType: 'application/json',
  });
});

test('over-budget input is refused with all passes measured and no export', async ({ page }) => {
  // 50 incompressible 400x300 images cannot fit in 1,474,560 bytes even at
  // the smallest ladder step (480px, quality 0.5).
  const noise = await generateNoisePng(page, { width: 400, height: 300 });
  await startDisk(page, 'Too much noise');
  const files = Array.from({ length: 50 }, (_, index) => ({
    name: `noise-${String(index + 1).padStart(2, '0')}.png`,
    mimeType: 'image/png',
    buffer: noise,
  }));
  await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles(files);
  await expect(page.getByRole('img', { name: 'Preview of noise-50.png' })).toBeVisible({
    timeout: 120_000,
  });
  await page.getByRole('button', { name: 'Continue to writer' }).click();
  await expect(page.getByTestId('writer-draft-summary')).toContainText('50 images selected');

  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });

  await page.getByRole('button', { name: 'Write to disk', exact: true }).click();
  await expect(page.getByTestId('over-capacity-message')).toBeVisible({ timeout: 170_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'over capacity' })).toBeVisible();
  await expect(page.getByTestId('write-stage')).toContainText('stopped');

  const records = await page.getByTestId('pass-record').allTextContents();
  expect(records).toHaveLength(7);
  const sizes = records.map((text) =>
    Number(/([\d,]+) bytes \(over by/.exec(text)?.[1]?.replace(/,/g, '') ?? '0'),
  );
  for (const size of sizes) expect(size).toBeGreaterThan(MAX_DISK_BYTES);
  console.log(`OVER_BUDGET_PASS_SIZES ${JSON.stringify(sizes)}`);

  await expect(page.getByText('No image was removed.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download .memorydisk' })).toHaveCount(0);
  await expect(page.getByTestId('archive-result')).toHaveCount(0);
  await expect(page.getByTestId('writer-draft-summary')).toContainText('50 images selected');
  expect(downloads).toBe(0);
});

test('cancel leaves the previous verified archive intact and exportable', async ({ page }) => {
  const original = await generateNoisePng(page, { width: 1200, height: 900 });
  await startDisk(page, 'Cancel me');
  await uploadBuffer(page, { name: 'noise.png', mimeType: 'image/png', buffer: original });
  await expect(page.getByRole('img', { name: 'Preview of noise.png' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to writer' }).click();

  const { bytes } = await writeAndMeasure(page);
  const before = await downloadArchive(page);
  expect(before.byteLength).toBe(bytes);

  // Slow the real encoder so there is a window to cancel an in-flight write.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  await page.getByRole('button', { name: 'Write again' }).click();
  await expect(page.getByTestId('write-stage')).toContainText(/Validating|Encoding|Packaging/);
  await page.getByRole('button', { name: 'Cancel writing' }).click();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  await expect(page.getByTestId('write-stage')).toContainText('Writing canceled');
  await expect(page.getByRole('heading', { name: 'Previous verified archive' })).toBeVisible();
  await expect(page.getByTestId('final-byte-value')).toHaveText(bytes.toLocaleString('en-US'));
  const after = await downloadArchive(page);
  expect(after.equals(before)).toBe(true);
  console.log(`CANCEL_PREVIOUS_ARCHIVE_BYTES ${after.byteLength}`);
});

test.describe('mobile layout and keyboard path', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('has no page-level horizontal overflow and keeps key controls keyboard reachable', async ({
    page,
  }) => {
    await page.goto('/');
    const taskbar = page.getByRole('navigation', { name: 'Workflow steps' });
    await expect(taskbar).toBeVisible();

    const create = page.getByRole('main').getByRole('button', { name: 'Create disk' });
    await create.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Create disk' })).toBeVisible();

    await page.getByLabel('Title').focus();
    await page.keyboard.type('Mobile disk');
    const continueButton = page.getByRole('button', { name: 'Continue to import' });
    await continueButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();

    const writer = taskbar.getByRole('button', { name: 'Writer' });
    await writer.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Write to disk', exact: true })).toBeEnabled();

    const back = page.getByRole('button', { name: 'Back to import' });
    await back.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();
    await expect(taskbar).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }));
    console.log(`MOBILE ${JSON.stringify(overflow)}`);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
    expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  });
});

test('no unsaved-draft warning after a successful save, and it returns after a further edit', async ({
  page,
}) => {
  const original = readFileSync(resolve(process.cwd(), 'tests', 'fixtures', 'synthetic-bondi.png'));
  await startDisk(page, 'Guard check');
  await uploadBuffer(page, { name: 'tiny.png', mimeType: 'image/png', buffer: original });
  await expect(page.getByText(/8 × 8 pixels/)).toBeVisible();

  const unloadPrevented = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });

  expect(await unloadPrevented()).toBe(true);

  await page.getByRole('button', { name: 'Continue to writer' }).click();
  await writeAndMeasure(page);
  // A finished write is not yet saved anywhere.
  expect(await unloadPrevented()).toBe(true);

  await page.getByRole('button', { name: 'Save to library' }).click();
  await expect(page.getByRole('button', { name: 'Go to library' })).toBeVisible();
  expect(await unloadPrevented()).toBe(false);

  await page.getByRole('button', { name: 'Back to import' }).click();
  await page.getByLabel('Caption for tiny.png').fill('Edited after save');
  expect(await unloadPrevented()).toBe(true);
});
