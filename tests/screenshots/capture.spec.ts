import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Captures real-browser screenshots of the main screens at mobile, tablet and
 * desktop widths using only synthetic, generated images (no personal photos).
 * Run with `npm run screenshots`. Output: docs/screenshots (or SHOT_DIR).
 */
const OUT = resolve(process.cwd(), process.env.SHOT_DIR ?? 'docs/screenshots');
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;

/** Draws a deterministic synthetic scene (sky, sun, hills) as a PNG. */
async function syntheticScene(page: Page, hue: number): Promise<Buffer> {
  const dataUrl = await page.evaluate(async (h) => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('No 2D context');
    const sky = ctx.createLinearGradient(0, 0, 0, 600);
    sky.addColorStop(0, `hsl(${h}, 70%, 70%)`);
    sky.addColorStop(1, `hsl(${(h + 40) % 360}, 80%, 88%)`);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 800, 600);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.arc(600, 150, 70, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `hsl(${(h + 120) % 360}, 45%, 45%)`;
    ctx.beginPath();
    ctx.moveTo(0, 600);
    ctx.quadraticCurveTo(200, 300, 450, 480);
    ctx.quadraticCurveTo(650, 380, 800, 520);
    ctx.lineTo(800, 600);
    ctx.fill();
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b === null ? rej(new Error('png')) : res(b)), 'image/png'),
    );
    return await new Promise<string>((res, rej) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => res(String(reader.result)), { once: true });
      reader.addEventListener('error', () => rej(new Error('reader')), { once: true });
      reader.readAsDataURL(blob);
    });
  }, hue);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

for (const viewport of VIEWPORTS) {
  test(`screens at ${viewport.name} (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const shot = async (name: string, fullPage = true) => {
      await page.waitForTimeout(600); // let entrance animations settle
      await page.screenshot({ path: resolve(OUT, `${viewport.name}-${name}.png`), fullPage });
    };
    const noOverflow = async (label: string) => {
      const widths = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        inner: window.innerWidth,
      }));
      expect(widths.doc, `${label} overflows horizontally`).toBeLessThanOrEqual(widths.inner);
    };

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeVisible();
    await shot('1-library-empty');
    await noOverflow('library-empty');

    await page.getByRole('main').getByRole('button', { name: 'Create disk' }).first().click();
    await page.getByLabel('Title').fill('Synthetic Summer');
    await page.getByText('Grape Purple', { exact: true }).click();
    await shot('2-create');
    await noOverflow('create');
    await page.getByRole('button', { name: 'Continue to import' }).click();

    const scenes = [];
    for (const [index, hue] of [20, 200, 300].entries()) {
      scenes.push({
        name: `scene-${index + 1}.png`,
        mimeType: 'image/png',
        buffer: await syntheticScene(page, hue),
      });
    }
    await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles(scenes);
    await expect(page.getByRole('img', { name: 'Preview of scene-3.png' })).toBeVisible();
    await page.getByLabel('Description').fill('Synthetic demo scenes. No personal photos.');
    await page.getByLabel('Story').fill('Three generated landscapes, made for the demo.');
    await page.getByLabel('Caption for scene-1.png').fill('Warm sunrise');
    await shot('3-import');
    await noOverflow('import');

    // Optional AI review with a stubbed /api/curate (labeled TEST FIXTURE; no live AI call).
    await page.route('**/api/curate', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}');
      const json =
        body.kind === 'status'
          ? { ok: true, kind: 'status', enabled: true }
          : {
              ok: true,
              kind: 'suggestions',
              model: 'test-fixture-model',
              suggestions: {
                selection: [
                  { id: 'img-01', keep: true, reason: 'Fixture: warm and well composed.' },
                  { id: 'img-02', keep: false, reason: 'Fixture: similar to another photo.' },
                  { id: 'img-03', keep: true, reason: 'Fixture: keep.' },
                ],
                similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Fixture group.' }],
                captions: [{ id: 'img-03', caption: 'Fixture caption for the pink scene.' }],
                story: 'Fixture story suggestion.',
              },
            };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
    });
    await page.getByRole('button', { name: 'Optional AI review' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'AI review (optional)' })).toBeVisible();
    await shot('10-ai-intro');
    await noOverflow('ai-intro');
    await page.getByRole('button', { name: 'Prepare AI request' }).click();
    await expect(page.getByTestId('consent-preview')).toBeVisible({ timeout: 60_000 });
    await shot('11-ai-consent');
    await noOverflow('ai-consent');
    await page.getByRole('button', { name: 'Send to AI' }).click();
    await expect(page.getByTestId('ai-review')).toBeVisible();
    await shot('12-ai-review');
    await noOverflow('ai-review');
    await page.getByRole('button', { name: 'Import', exact: true }).last().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();

    await page.getByRole('button', { name: 'Continue to writer' }).click();
    await shot('4-writer-idle');
    await noOverflow('writer-idle');

    // Throttle so the real encoder is observable mid-run.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });
    await page.getByRole('button', { name: 'Write to disk', exact: true }).click();
    await expect(page.getByTestId('write-stage')).toContainText(/Encoding|Packaging|Validating|Verifying/);
    await shot('5-writer-running');
    await noOverflow('writer-running');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await expect(page.getByTestId('write-stage')).toContainText('Ready', { timeout: 120_000 });
    await shot('6-writer-ready');
    await noOverflow('writer-ready');

    await page.getByRole('button', { name: 'Save to library' }).click();
    await expect(page.getByRole('button', { name: 'Go to library' })).toBeVisible();
    await shot('7-writer-saved');

    await page.getByRole('button', { name: 'Go to library' }).click();
    await expect(page.getByTestId('disk-item')).toHaveCount(1);
    await shot('8-library-with-disk');
    await noOverflow('library-with-disk');

    await page.getByRole('button', { name: 'Open Synthetic Summer' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(300);
    await shot('9-viewer');
    await noOverflow('viewer');
  });
}
