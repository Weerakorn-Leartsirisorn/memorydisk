import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { MAX_DISK_BYTES } from '../../src/core/constants';

/**
 * Optional AI review in real Chromium. /api/curate is intercepted with
 * page.route and answered with labeled TEST FIXTURES; no real AI call and no
 * personal data. Images are synthetic canvas noise generated in the page.
 */

const AI_ROUTE = '**/api/curate';

async function startDisk(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create disk' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue to import' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();
}

async function syntheticPng(page: Page, seed: number): Promise<Buffer> {
  const dataUrl = await page.evaluate(async (initialSeed) => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('No 2D context.');
    let state = initialSeed >>> 0;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const image = context.createImageData(canvas.width, canvas.height);
    for (let index = 0; index < image.data.length; index += 4) {
      image.data[index] = Math.floor(random() * 256);
      image.data[index + 1] = Math.floor(random() * 256);
      image.data[index + 2] = Math.floor(random() * 256);
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png');
  }, seed);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

async function importImages(page: Page, names: readonly string[]): Promise<void> {
  const files = [];
  for (const [index, name] of names.entries()) {
    files.push({ name, mimeType: 'image/png', buffer: await syntheticPng(page, 1000 + index) });
  }
  await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles(files);
  await expect(page.getByTestId('selected-count')).toHaveText(
    `${names.length} of ${names.length} selected for the disk.`,
  );
}

function trackCurateRequests(page: Page): { kinds: string[] } {
  const tracker = { kinds: [] as string[] };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/curate') {
      const body = request.postData() ?? '';
      tracker.kinds.push(body.includes('"kind":"status"') ? 'status' : 'curate');
    }
  });
  return tracker;
}

async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function openReviewAndPrepare(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Optional AI review' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'AI review (optional)' })).toBeVisible();
  await page.getByRole('button', { name: 'Prepare AI request' }).click();
  await expect(page.getByTestId('consent-preview')).toBeVisible({ timeout: 60_000 });
}

async function writeArchive(page: Page): Promise<Buffer> {
  await expect(page.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeVisible();
  await page.getByRole('button', { name: 'Write to disk', exact: true }).click();
  await expect(page.getByTestId('write-stage')).toContainText('Ready', { timeout: 150_000 });
  const bytes = Number(
    ((await page.getByTestId('final-byte-value').textContent()) ?? '').replace(/[^0-9]/g, ''),
  );
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(MAX_DISK_BYTES);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .memorydisk' }).click();
  const path = await (await downloadEvent).path();
  if (path === null) throw new Error('No download path.');
  const archive = readFileSync(path);
  expect(archive.byteLength).toBe(bytes);
  expect(archive.byteLength).toBeLessThanOrEqual(MAX_DISK_BYTES);
  return archive;
}

test('refusing consent sends zero /api/curate requests and manual writing still works', async ({ page }) => {
  const tracker = trackCurateRequests(page);
  await page.route(AI_ROUTE, (route) => fulfillJson(route, 500, { unexpected: true }));
  await startDisk(page, 'Consent refusal');
  await importImages(page, ['first.png', 'second.png']);
  await page.getByLabel('Description').fill('Synthetic notes.');
  await openReviewAndPrepare(page);

  const preview = page.getByTestId('consent-preview');
  await expect(preview.getByTestId('consent-thumbnail')).toHaveCount(2);
  for (const text of await preview.getByTestId('consent-thumbnail').allTextContents()) {
    const match = /(\d+) × (\d+) px · ([\d,]+) bytes/.exec(text);
    expect(match).not.toBeNull();
    expect(Math.max(Number(match![1]), Number(match![2]))).toBeLessThanOrEqual(512);
    expect(Number(match![3]!.replace(/,/g, ''))).toBeLessThanOrEqual(80 * 1024);
  }
  await expect(preview.getByTestId('consent-text')).toContainText('“Synthetic notes.”');
  await expect(preview).not.toContainText('first.png');

  await page.getByRole('button', { name: 'Don’t send' }).click();
  await expect(page.getByTestId('ai-refused')).toContainText('Nothing was sent');
  await page.waitForTimeout(300);
  expect(tracker.kinds).toEqual([]);

  await page.getByRole('button', { name: 'Continue to writer' }).click();
  const archive = await writeArchive(page);
  const zip = await JSZip.loadAsync(archive);
  expect(Object.keys(zip.files).filter((name) => name.startsWith('images/'))).toHaveLength(2);
  expect(tracker.kinds).toEqual([]);
});

test('approve, review with accept/edit/reject, pinned stays, and write fits the cap', async ({ page }) => {
  const tracker = trackCurateRequests(page);
  let curateBody: { images: { id: string; dataBase64: string; caption?: string }[] } | null = null;
  await page.route(AI_ROUTE, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (body.kind === 'status') return fulfillJson(route, 200, { ok: true, kind: 'status', enabled: true });
    curateBody = body;
    // TEST FIXTURE: hand-written suggestions, not model output.
    return fulfillJson(route, 200, {
      ok: true,
      kind: 'suggestions',
      model: 'test-fixture-model',
      suggestions: {
        selection: [
          { id: 'img-01', keep: false, reason: 'Fixture: suggests dropping the pinned one.' },
          { id: 'img-02', keep: false, reason: 'Fixture: near-duplicate.' },
          { id: 'img-03', keep: true, reason: 'Fixture: keep.' },
        ],
        similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Fixture group.' }],
        captions: [
          { id: 'img-01', caption: 'Fixture caption one.' },
          { id: 'img-03', caption: 'Fixture caption three.' },
        ],
        story: 'Fixture story text.',
      },
    });
  });

  await startDisk(page, 'Reviewed disk');
  await importImages(page, ['alpha.png', 'beta.png', 'gamma.png']);
  await page.getByRole('button', { name: 'Pin alpha.png' }).click();
  await page.getByLabel('Caption for alpha.png').fill('My own alpha caption');
  await page.getByLabel('Story').fill('My own story.');
  await openReviewAndPrepare(page);
  await page.getByRole('button', { name: 'Send to AI' }).click();
  await expect(page.getByTestId('ai-review')).toBeVisible();

  expect(tracker.kinds).toEqual(['status', 'curate']);
  expect(curateBody).not.toBeNull();
  const sent = curateBody!;
  expect(sent.images.map((image) => image.id)).toEqual(['img-01', 'img-02', 'img-03']);
  for (const image of sent.images) {
    expect(Buffer.from(image.dataBase64, 'base64').byteLength).toBeLessThanOrEqual(80 * 1024);
  }
  expect(JSON.stringify(sent)).not.toMatch(/alpha\.png|beta\.png|gamma\.png|My own story/);

  // Pinned image: AI removal is shown as protected and cannot be accepted.
  await expect(page.getByTestId('pinned-protected')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept: remove alpha.png from selection' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Accept: remove beta.png from selection' }).click();
  await page.getByRole('button', { name: 'Reject: replace caption for alpha.png' }).click();
  await page.getByLabel('Suggested caption for gamma.png').fill('Edited gamma caption');
  await page.getByRole('button', { name: 'Accept: set caption for gamma.png' }).click();
  await page.getByRole('button', { name: 'Accept: story suggestion' }).click();
  await page.getByRole('button', { name: 'Apply accepted suggestions' }).click();
  await expect(page.getByTestId('review-summary')).toContainText('1 unticked');
  await expect(page.getByTestId('review-summary')).toContainText('1 pinned photo was kept');

  await page.getByRole('button', { name: 'Continue to writer' }).click();
  const zip = await JSZip.loadAsync(await writeArchive(page));
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  expect(manifest.memories.map((m: { caption: string }) => m.caption)).toEqual([
    'My own alpha caption',
    'Edited gamma caption',
  ]);
  expect(manifest.memories[0].pinned).toBe(true);
  expect(await zip.file('story.md')!.async('string')).toBe('My own story.\n\nFixture story text.');
});

test('invalid AI response and an outage both fall back to manual mode', async ({ page }) => {
  let mode: 'invalid' | 'outage' = 'invalid';
  await page.route(AI_ROUTE, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (body.kind === 'status') return fulfillJson(route, 200, { ok: true, kind: 'status', enabled: true });
    if (mode === 'outage') return route.abort('connectionfailed');
    // TEST FIXTURE: references an id that was never sent.
    return fulfillJson(route, 200, {
      ok: true,
      kind: 'suggestions',
      model: 'test-fixture-model',
      suggestions: {
        selection: [{ id: 'img-09', keep: false, reason: 'Unknown id.' }],
        similarGroups: [],
        captions: [],
        story: '',
      },
    });
  });

  await startDisk(page, 'Fallback disk');
  await importImages(page, ['one.png', 'two.png']);
  await openReviewAndPrepare(page);
  await page.getByRole('button', { name: 'Send to AI' }).click();
  await expect(page.getByTestId('ai-error')).toContainText('did not pass validation');

  mode = 'outage';
  await page.getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('button', { name: 'Prepare AI request' }).click();
  await expect(page.getByTestId('consent-preview')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Send to AI' }).click();
  await expect(page.getByTestId('ai-error')).toContainText('could not be reached');

  await page.getByRole('button', { name: 'Continue to writer' }).click();
  const zip = await JSZip.loadAsync(await writeArchive(page));
  expect(Object.keys(zip.files).filter((name) => name.startsWith('images/'))).toHaveLength(2);
});
