import { expect, test, type Page } from '@playwright/test';

/** Keyboard reachability, visible focus and reduced-motion checks in real Chromium. */

interface FocusInfo {
  readonly key: string;
  readonly label: string;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
}

async function focusInfo(page: Page): Promise<FocusInfo | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (el === null || el === document.body || el === document.documentElement) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const label =
      (el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('id') ?? '')
        .trim()
        .slice(0, 40) || el.tagName;
    return {
      key: `${el.tagName}|${label}|${Math.round(rect.x)}|${Math.round(rect.y + window.scrollY)}`,
      label: `${el.tagName.toLowerCase()} "${label}"`,
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
    };
  });
}

/** Tabs through the page until focus cycles back; fails on a trap or a missing focus ring. */
async function tabThrough(page: Page, where: string): Promise<number> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen = new Set<string>();
  for (let step = 0; step < 120; step += 1) {
    await page.keyboard.press('Tab');
    const info = await focusInfo(page);
    if (info === null) {
      // Focus left the document (browser chrome): a normal, non-trapping cycle end.
      return seen.size;
    }
    if (seen.has(info.key)) return seen.size;
    seen.add(info.key);
    expect(
      info.outlineStyle !== 'none' && info.outlineWidth >= 2,
      `${where}: no visible focus outline on ${info.label}`,
    ).toBe(true);
  }
  throw new Error(`${where}: focus never cycled (possible keyboard trap)`);
}

async function syntheticPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#69bec8';
    context.fillRect(0, 0, 160, 120);
    context.fillStyle = '#a58cda';
    context.fillRect(40, 30, 80, 60);
    return canvas.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

test('every interactive control is keyboard reachable with a visible focus ring across the main flow', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeVisible();
  expect(await tabThrough(page, 'library')).toBeGreaterThan(3);

  // Keyboard-only navigation into create.
  await page.getByRole('main').getByRole('button', { name: 'Create disk' }).first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Title')).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
  expect(await tabThrough(page, 'create')).toBeGreaterThan(5);

  await page.getByLabel('Title').fill('Keyboard disk');
  await page.getByRole('button', { name: 'Continue to import' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Import memories' })).toBeVisible();
  await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles([
    { name: 'kbd.png', mimeType: 'image/png', buffer: await syntheticPng(page) },
  ]);
  await expect(page.getByTestId('selected-count')).toHaveText('1 of 1 selected for the disk.');
  expect(await tabThrough(page, 'import')).toBeGreaterThan(10);

  await page.getByRole('button', { name: 'Continue to writer' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeVisible();
  expect(await tabThrough(page, 'writer')).toBeGreaterThan(3);

  await page.getByRole('button', { name: 'Write to disk', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('write-stage')).toContainText('Ready', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Save to library' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Go to library' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('disk-item')).toHaveCount(1);
  expect(await tabThrough(page, 'library with disk')).toBeGreaterThan(5);

  await page.getByRole('button', { name: 'Open Keyboard disk' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  expect(await tabThrough(page, 'viewer')).toBeGreaterThan(3);
});

test('AI consent and review move focus into the new content and offer a keyboard exit', async ({ page }) => {
  await page.route('**/api/curate', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    // TEST FIXTURE: no live AI call.
    const json =
      body.kind === 'status'
        ? { ok: true, kind: 'status', enabled: true }
        : {
            ok: true,
            kind: 'suggestions',
            model: 'test-fixture-model',
            suggestions: {
              selection: [{ id: 'img-01', keep: true, reason: 'Fixture.' }],
              similarGroups: [],
              captions: [],
              story: 'Fixture story.',
            },
          };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
  });
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create disk' }).first().click();
  await page.getByLabel('Title').fill('Consent focus');
  await page.getByRole('button', { name: 'Continue to import' }).click();
  await page.getByLabel('Choose JPEG, PNG, or WebP images').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: await syntheticPng(page) },
  ]);
  await expect(page.getByTestId('selected-count')).toHaveText('1 of 1 selected for the disk.');
  await page.getByRole('button', { name: 'Optional AI review' }).click();
  await page.getByRole('button', { name: 'Prepare AI request' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('consent-preview')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#consent-heading')).toBeFocused();
  expect(await tabThrough(page, 'consent')).toBeGreaterThan(2);

  await page.getByRole('button', { name: 'Don’t send' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ai-refused')).toBeFocused();

  await page.getByRole('button', { name: 'Prepare AI request' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('consent-preview')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Send to AI' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ai-review')).toBeVisible();
  await expect(page.locator('#review-heading')).toBeFocused();
  expect(await tabThrough(page, 'ai review')).toBeGreaterThan(2);
});

test('prefers-reduced-motion disables wobble, insert and hover animations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'My Disks' })).toBeVisible();

  const reduced = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'drive-spin';
    document.body.append(probe);
    const wobble = getComputedStyle(probe).animationName;
    probe.remove();
    const insert = getComputedStyle(document.querySelector('.disk-insert')!).animationName;
    return { wobble, insert };
  });
  expect(reduced).toEqual({ wobble: 'none', insert: 'none' });

  const shortcut = page.locator('.floppy-hover').first();
  await shortcut.hover();
  await expect(shortcut).toHaveCSS('transform', 'none');

  // Control: with motion allowed, the same classes do animate.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const normal = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'drive-spin';
    document.body.append(probe);
    const wobble = getComputedStyle(probe).animationName;
    probe.remove();
    return { wobble, insert: getComputedStyle(document.querySelector('.disk-insert')!).animationName };
  });
  expect(normal).toEqual({ wobble: 'disk-wobble', insert: 'disk-insert' });
});
