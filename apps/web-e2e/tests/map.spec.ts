import type { Page } from '@playwright/test';
import { BASE_URL } from '../env.js';
import { startArchive } from '../support/archive.js';
import { uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

/** GPS 55.75 N 37.62 E. */
const PLACED = 'exif-orient6.jpg';
const TOWN = { en: 'Moscow', ru: 'Москва' };
/** The storage, where the previews are (S3_PUBLIC_ENDPOINT of the e2e API). */
const STORAGE = process.env['S3_ENDPOINT']?.trim() || 'http://127.0.0.1:3900';

const circles = (page: Page) => page.locator('[data-place]');
const panel = (page: Page) => page.locator(hook('map-panel'));

/** A family of one, whom no other scenario shows a photo: one taken in Moscow, one without a place. */
async function openArchive(page: Page, lang: Lang, run: string): Promise<void> {
  await startArchive(page, lang, run);
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(
    [PLACED, 'no-offset.jpg'].map((name) => ({
      name,
      mimeType: 'image/jpeg',
      buffer: uniqueJpeg(`${run}-${name}`, name),
    })),
  );
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
  // The worker names the place after it has read the photo.
  await expect(async () => {
    const { items } = await (
      await page.request.get('/api/v1/timeline', { params: { q: TOWN[lang], limit: 10 } })
    ).json();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('ready');
  }).toPass({ timeout: 60_000 });
}

/** What the page asks of anybody but us. */
function watchOutside(page: Page): string[] {
  const outside: string[] = [];
  const ours = [BASE_URL, STORAGE].map((url) => new URL(url).origin);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['blob:', 'data:'].includes(url.protocol)) return;
    if (!ours.includes(url.origin)) outside.push(request.url());
  });
  return outside;
}

const query = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

test('shows where photos were taken, opens a place, and finds it by name', async ({
  page,
  lang,
}, info) => {
  test.setTimeout(120_000);
  const texts = text(lang, 'gallery');
  const outside = watchOutside(page);
  await openArchive(page, lang, `${info.project.name}-${Date.now()}`);

  await page.goto('/');
  await page.locator(hook('level-map')).click();
  await expect(page).toHaveURL(/\/map/);
  await expect(circles(page)).toHaveCount(1);
  await expect(page.locator(hook('no-place'))).toContainText('1');
  await expect(page.getByRole('link', { name: 'OpenStreetMap' })).toBeVisible();

  await circles(page).click();
  await expect(panel(page).locator(hook('panel-title'))).toHaveText(TOWN[lang]);
  const place = query(page, 'place');
  expect(place).toMatch(/^\d+\.\d+\.\d+/);
  await panel(page).locator(hook('photo-link')).click();
  await expect(page).toHaveURL(/\/map\/photos\//);
  expect(query(page, 'place')).toBe(place);
  await page.keyboard.press('i');
  await expect(page.locator(hook('info-place'))).toContainText(TOWN[lang]);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/map\?/);
  await expect(panel(page)).toBeVisible();

  await panel(page).locator(hook('panel-timeline')).click();
  await expect(page).toHaveURL(/\/\?place=/);
  await expect(page.locator(hook('photo-link'))).toHaveCount(1);
  const chip = page.locator(hook('filter-chip-place'));
  await expect(chip).toContainText(TOWN[lang]);
  await chip.click();
  await expect(page).toHaveURL('/');
  await expect(page.locator(hook('photo-link'))).toHaveCount(2);

  await page.locator(hook('photo-search')).fill(TOWN[lang].toLowerCase());
  await expect(page.locator(hook('photo-link'))).toHaveCount(1);
  await page.locator(hook('photo-link')).click();
  // The panel of the viewer is still open from the last time.
  await page.locator(hook('info-on-map')).click();
  await expect(page).toHaveURL(/\/map\?.*place=/);
  await expect(panel(page).locator(hook('panel-title'))).toHaveText(TOWN[lang]);
  await page.reload();
  await expect(panel(page).locator(hook('panel-title'))).toHaveText(TOWN[lang]);
  await expect(panel(page).locator(hook('photo-link'))).toHaveCount(1);
  await expect(circles(page)).toHaveAttribute('aria-pressed', 'true');

  // Over a map narrowed by a search, the way to a photo's place drops the search.
  await page.goto(`/map?q=${encodeURIComponent(TOWN[lang])}&view=3/50/30`);
  await circles(page).click();
  await panel(page).locator(hook('photo-link')).click();
  await page.locator(hook('info-on-map')).click();
  await expect(page).toHaveURL(/\/map\?.*view=14/);
  await expect(panel(page).locator(hook('panel-title'))).toHaveText(TOWN[lang]);
  expect(query(page, 'q')).toBeNull();
  await page.waitForTimeout(1500);
  expect(query(page, 'view')).toMatch(/^14\//);

  await page.goto('/map');
  await page.locator(hook('no-place')).click();
  await expect(page).toHaveURL(/\/\?place=none/);
  await expect(page.locator(hook('photo-link'))).toHaveCount(1);
  await expect(chip).toContainText(t(texts, 'filter.chip.noPlace'));

  expect(outside).toEqual([]);
});

test('deleted over the map, a photo leaves it; Undo brings it back', async ({
  page,
  lang,
}, info) => {
  await openArchive(page, lang, `${info.project.name}-undo-${Date.now()}`);
  await page.goto('/map');
  await circles(page).click();
  await panel(page).locator(hook('photo-link')).click();
  await page.locator(hook('viewer-delete')).click();
  await expect(page).toHaveURL(/\/map(\?|$)/);
  await expect(panel(page)).toHaveCount(0);
  await expect(circles(page)).toHaveCount(0);
  // Nothing has a place now, and everything again: without a reload.
  await page.locator('mat-snack-bar-container button').click();
  await expect(circles(page)).toHaveCount(1);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('a finger moves the map and scrolls the sheet, never the page', async ({
    page,
    lang,
  }, info) => {
    await openArchive(page, lang, `${info.project.name}-phone-${Date.now()}`);
    await page.goto('/map');
    await expect(circles(page)).toHaveCount(1);
    const cdp = await page.context().newCDPSession(page);
    const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
      const at = (part: number) => [{ x: from.x + dx * part, y: from.y + dy * part }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 8) });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const middle = async (of: ReturnType<Page['locator']>) => {
      const box = (await of.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const scrolled = () => page.evaluate<number[]>('[scrollX, scrollY]');

    // On the map itself.
    const before = await middle(circles(page));
    await drag({ x: before.x, y: before.y + 90 }, 60, -60);
    await expect.poll(async () => (await middle(circles(page))).x).toBeGreaterThan(before.x + 20);
    // On a circle: the map moves too, and nothing opens.
    const moved = await middle(circles(page));
    await drag(moved, -60, 40);
    await expect.poll(async () => (await middle(circles(page))).x).toBeLessThan(moved.x - 20);
    expect(query(page, 'place')).toBeNull();
    expect(await scrolled()).toEqual([0, 0]);

    await circles(page).tap();
    await expect(panel(page).locator(hook('panel-title'))).toHaveText(TOWN[lang]);
    const [map, sheet] = [
      (await page.locator('sk-map-canvas').boundingBox())!,
      (await panel(page).boundingBox())!,
    ];
    expect(sheet.y).toBeGreaterThanOrEqual(map.y + map.height - 1);
    await expect(panel(page).locator(hook('photo-link'))).toBeVisible();
    await drag({ x: 180, y: sheet.y + sheet.height - 30 }, 0, -150);
    await expect.poll(() => panel(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await scrolled()).toEqual([0, 0]);
    await expect(page).toHaveURL(/\/map\?/);
  });
});
