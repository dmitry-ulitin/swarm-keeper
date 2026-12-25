import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, FIRST, LAST, july, openLongTimeline } from '../support/timeline.js';

const FIXTURE = new URL('../../api/test/fixtures/exif-orient6.jpg', import.meta.url);
const ids = (page: Page) =>
  page.locator(hook('photo-link')).evaluateAll((links) => links.map((a) => a.dataset['id']!));

test('jumps to an old year and opens a photo', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await page.locator(hook('timeline-scale')).press('End');
  const oldest = july(page, lang, FIRST);
  await expect(oldest.locator('.name')).toBeInViewport();
  await expect(oldest.locator(hook('photo-link'))).toHaveCount(EACH);
  await oldest.locator(hook('photo-link')).first().click();
  await expect(page.locator(hook('viewer'))).toBeVisible();
});

test('closing the viewer lands on the photo shown last', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const start = july(page, lang, LAST).locator(hook('photo-link')).first();
  await start.click();
  await expect(page.locator(hook('viewer'))).toBeVisible();
  // Three years back: that month was never near the screen.
  for (let i = 0; i < EACH * 3; i++) {
    const before = page.url();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.url()).not.toBe(before);
  }
  const id = page.url().split('/').at(-1)!;
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
  const tile = page.locator(`${hook('photo-link')}[data-id="${id}"]`);
  await expect(tile).toBeInViewport({ ratio: 1 });
  await expect(tile).toBeFocused();
  await expect(july(page, lang, LAST - 3).locator(`[data-id="${id}"]`)).toHaveCount(1);
});

test('a month that fails recovers', async ({ page, lang }) => {
  let failures = 0;
  await page.route(/\/api\/v1\/timeline\?.*month=1978-07/, (route) =>
    failures++ === 0 ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
  );
  await openLongTimeline(page, lang);
  await page.locator(hook('timeline-scale')).press('End');
  const oldest = july(page, lang, FIRST);
  await expect(oldest.locator(hook('month-failed'))).toBeVisible();
  await expect(july(page, lang, FIRST + 1).locator(hook('photo-link'))).toHaveCount(EACH);
  await oldest.locator(hook('month-retry')).click();
  await expect(oldest.locator(hook('photo-link'))).toHaveCount(EACH);
  await expect(page.locator(hook('month-failed'))).toHaveCount(0);
});

test('the place survives an upload', async ({ page, lang }, info) => {
  await openLongTimeline(page, lang);
  const scale = page.locator(hook('timeline-scale'));
  await scale.press('End');
  for (let year = FIRST; year < 2009; year++) await scale.press('ArrowUp');
  const section = july(page, lang, 2009);
  await expect(section.locator(hook('photo-link'))).toHaveCount(EACH);
  const tile = section.locator(hook('photo-link')).first();
  await expect(tile).toBeInViewport();
  const top = async () => (await tile.boundingBox())!.y;
  const before = await top();
  const shown = await ids(page);

  // Taken in July 2023, above what is on the screen. A fresh sha256, the same EXIF.
  const processed = page.waitForResponse(
    async (res) =>
      /\/api\/v1\/timeline\/summary$/.test(res.url()) &&
      ((await res.json()) as { months: { month: string; photos: number }[] }).months.some(
        (month) => month.month === '2023-07' && month.photos === EACH + 1,
      ),
    { timeout: 45_000 },
  );
  await page.locator(hook('upload-input')).setInputFiles({
    name: 'IMG_0614.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([
      readFileSync(FIXTURE),
      Buffer.from(`scale-${info.project.name}-${Date.now()}`),
    ]),
  });
  await processed;
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  expect(await ids(page)).toEqual(shown);
});
