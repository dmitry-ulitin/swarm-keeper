import type { Locator, Page } from '@playwright/test';
import { BASE_URL } from '../env.js';
import { createMember, signInPage, sql, uniqueEmail } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, LAST, july, openLongTimeline } from '../support/timeline.js';

const FAVORITES = '/?favorite=yes';
const PASSWORD = 'favorites password 2026';

const tiles = (page: Page) => page.locator(hook('photo-link'));
const tile = (page: Page, id: string) => page.locator(`${hook('photo-link')}[data-id="${id}"]`);
const undo = (page: Page) => page.locator('mat-snack-bar-container button').click();

/** The ids of the newest month, newest first. */
async function newest(page: Page, lang: string): Promise<string[]> {
  const links = july(page, lang, LAST).locator(hook('photo-link'));
  await expect(links).toHaveCount(EACH);
  return Promise.all(
    (await links.all()).map(async (link) => (await link.getAttribute('data-id'))!),
  );
}

/** Presses the star of a tile, as the mouse does: over the tile first. */
async function pressStar(photo: Locator): Promise<void> {
  await photo.hover();
  await photo.locator(hook('tile-star')).click();
}

/** Marks photos without the interface. */
async function star(page: Page, ids: string[]): Promise<void> {
  const res = await page.context().request.post('/api/v1/assets/favorite', {
    headers: { origin: BASE_URL },
    data: { ids, favorite: true },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

test('stars two photos, filters, and Undo brings one back', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const [first, second] = (await newest(page, lang)) as [string, string];
  for (const id of [first, second]) {
    await pressStar(tile(page, id));
    await expect(tile(page, id).locator(`${hook('tile-star')}.favorite`)).toBeVisible();
  }
  await expect(page).toHaveURL('/');

  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-favorite-yes')).click();
  await page.locator(hook('filter-done')).click();
  await expect(page).toHaveURL(FAVORITES);
  await expect(tiles(page)).toHaveCount(2);
  await pressStar(tile(page, first));
  await expect(tiles(page)).toHaveCount(1);
  await undo(page);
  await expect(tiles(page)).toHaveCount(2);
  await page.reload();
  await expect(tiles(page)).toHaveCount(2);
});

test('the viewer pages through favorites', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const ids = await newest(page, lang);
  const [first, second, third] = [ids[0]!, ids[3]!, ids[7]!];
  await star(page, [first, second, third]);
  await page.goto(FAVORITES);
  await expect(tiles(page)).toHaveCount(3);
  await tile(page, first).click();
  await expect(page).toHaveURL(`/photos/${first}?favorite=yes`);
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(`/photos/${second}?favorite=yes`);

  const button = page.locator(hook('viewer-favorite'));
  await expect(button).toHaveClass(/favorite/);
  const reread = page.waitForResponse(/\/timeline\/summary/);
  // The address changes a moment before the photo does, and until then F is not for this photo.
  await expect(async () => {
    await page.keyboard.press('f');
    await expect(button).not.toHaveClass(/favorite/, { timeout: 1000 });
  }).toPass();
  // Saved, and the counts are read again: from now on the arrows pass it by.
  await reread;
  await expect(page).toHaveURL(`/photos/${second}?favorite=yes`);
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(`/photos/${third}?favorite=yes`);
  await page.keyboard.press('ArrowLeft');
  await expect(page).toHaveURL(`/photos/${first}?favorite=yes`);
  await page.locator(hook('viewer-close')).click();
  await expect(page).toHaveURL(FAVORITES);
  await expect(tiles(page)).toHaveCount(2);
  await undo(page);
  await expect(tiles(page)).toHaveCount(3);
});

test('stars a selection, and takes the stars off', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const month = july(page, lang, LAST);
  const pick = async () => {
    await month.locator('sk-month-heading').hover();
    await month.locator(hook('group-ring')).click();
    await page.locator(hook('selection-more')).click();
    await page.locator(hook('selection-favorite')).click();
  };
  await newest(page, lang);
  await pick();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);
  await expect(month.locator(`${hook('tile-star')}.favorite`)).toHaveCount(EACH);
  await page.goto(FAVORITES);
  await expect(tiles(page)).toHaveCount(EACH);
  await pick();
  await expect(page.locator(hook('timeline-none'))).toBeVisible();
  await undo(page);
  await expect(tiles(page)).toHaveCount(EACH);
});

test('a viewer’s star is their own', async ({ page, lang, browser }) => {
  await openLongTimeline(page, lang);
  const [id] = (await newest(page, lang)) as [string];
  const show = (visibility: string) =>
    sql(
      `update asset set visibility = $2, taken_at_local = '1977-07-01 12:00:00' where id = $1::uuid`,
      [id, visibility],
    );
  const email = uniqueEmail('stars');
  await createMember(email, PASSWORD, lang, 'viewer');
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    // For the family, in a month of its own, while the scenario lasts.
    await show('family');
    const guest = await context.newPage();
    await signInPage(guest, email, PASSWORD);
    await guest.goto(`/photos/${id}`);
    await guest.locator(hook('viewer-favorite')).click();
    await expect(guest.locator(hook('viewer-favorite'))).toHaveClass(/favorite/);
    await guest.goto(FAVORITES);
    await expect(tile(guest, id)).toHaveCount(1);
    await expect(tiles(guest)).toHaveCount(1);

    await page.goto(`/photos/${id}`);
    await expect(page.locator(hook('viewer-favorite'))).toBeVisible();
    await expect(page.locator(hook('viewer-favorite'))).not.toHaveClass(/favorite/);
    await page.goto(FAVORITES);
    await expect(page.locator(hook('timeline-none'))).toBeVisible();
  } finally {
    await show('private');
    await context.close();
  }
});

test('on a touch screen a tap on the star opens the photo', async ({ browser, lang }) => {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 375, height: 740 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await openLongTimeline(page, lang);
    const [id] = (await newest(page, lang)) as [string];
    await star(page, [id]);
    await page.reload();
    const mark = tile(page, id).locator(hook('tile-star'));
    await expect(mark).toBeVisible();
    const box = (await mark.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page).toHaveURL(`/photos/${id}`);
    await expect(page.locator(hook('viewer-favorite'))).toHaveClass(/favorite/);
  } finally {
    await context.close();
  }
});

test('in small tiles the ring, the lock and the star do not overlap', async ({ page, lang }) => {
  const email = await openLongTimeline(page, lang);
  await sql(
    `update blob set width = 2160, height = 3840 where id in (
       select blob_id from asset where owner_id = (select id from "user" where email = $1))`,
    [email],
  );
  await page.reload();
  await page.locator('sk-tile-size-switch button').first().click();
  const [id] = (await newest(page, lang)) as [string];
  const photo = tile(page, id);
  await photo.hover();
  await expect(photo.locator(hook('tile-star'))).toHaveCSS('opacity', '1');
  const boxes = await Promise.all(
    ['tile-check', 'tile-private', 'tile-star'].map(
      async (name) => (await photo.locator(hook(name)).boundingBox())!,
    ),
  );
  const whole = (await photo.boundingBox())!;
  expect(whole.width).toBeLessThan(80);
  const inside = (box: typeof whole) =>
    box.x >= whole.x &&
    box.y >= whole.y &&
    box.x + box.width <= whole.x + whole.width &&
    box.y + box.height <= whole.y + whole.height;
  expect(boxes.every(inside)).toBe(true);
  const [ring, lock, mark] = boxes as [typeof whole, typeof whole, typeof whole];
  const apart = (a: typeof whole, b: typeof whole) =>
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  expect([apart(ring, lock), apart(ring, mark), apart(lock, mark)]).toEqual([true, true, true]);
});
