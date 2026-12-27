import type { Page } from '@playwright/test';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, LAST, july, openLongTimeline } from '../support/timeline.js';

const tile = (page: Page, id: string) => page.locator(`${hook('photo-link')}[data-id="${id}"]`);
const lock = (page: Page, id: string) => tile(page, id).locator(hook('tile-lock'));
const undo = (page: Page) => page.locator('mat-snack-bar-container button').click();

/** The newest photo of the member's own, private like the rest. */
async function newest(page: Page, lang: string): Promise<string> {
  const links = july(page, lang, LAST).locator(hook('photo-link'));
  await expect(links).toHaveCount(EACH);
  return (await links.first().getAttribute('data-id'))!;
}

async function press(page: Page, id: string): Promise<void> {
  await tile(page, id).hover();
  await lock(page, id).click();
}

test('the lock on a tile switches who sees the photo, like the star', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const id = await newest(page, lang);
  // Out of the way until the mouse is on the tile.
  await expect(lock(page, id)).toHaveCSS('opacity', '0');
  await tile(page, id).hover();
  await expect(lock(page, id)).toHaveCSS('opacity', '1');

  // Shown to the family: the lock is open, and only under the mouse too.
  await press(page, id);
  await expect(lock(page, id)).toHaveClass(/off/);
  await expect(lock(page, id)).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await expect(lock(page, id)).toHaveCSS('opacity', '0');
  await expect(page).toHaveURL('/');

  // And private again, for the server too.
  await press(page, id);
  await expect(lock(page, id)).not.toHaveClass(/off/);
  await page.reload();
  await expect(lock(page, id)).not.toHaveClass(/off/);
});

test('while selecting every tile says whether it is private and a favorite', async ({
  page,
  lang,
}) => {
  await openLongTimeline(page, lang);
  const id = await newest(page, lang);
  const month = july(page, lang, LAST);
  const marks = (name: string) => month.locator(hook(name));
  await expect(marks('tile-private')).toHaveCount(0);

  await tile(page, id).hover();
  await tile(page, id).locator(hook('tile-check')).click();
  await page.mouse.move(0, 0);
  await expect(marks('tile-private')).toHaveCount(EACH);
  await expect(marks('tile-no-favorite')).toHaveCount(EACH);
  for (const name of ['tile-private', 'tile-no-favorite']) {
    await expect(marks(name).last()).toHaveCSS('opacity', '1');
  }

  // Shown to the family: the lock on it is open, and still only a mark.
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-share')).click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);
  await tile(page, id).hover();
  await tile(page, id).locator(hook('tile-check')).click();
  await page.mouse.move(0, 0);
  await expect(marks('tile-private')).toHaveCount(EACH - 1);
  await expect(marks('tile-shown')).toHaveCount(1);
  await expect(tile(page, id).locator(hook('tile-shown'))).toHaveCSS('opacity', '1');
  // Private again, as the other scenarios expect.
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-hide')).click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);
  await tile(page, id).hover();
  await tile(page, id).locator(hook('tile-check')).click();
  await expect(marks('tile-private')).toHaveCount(EACH);

  await page.locator(hook('selection-clear')).click();
  await page.mouse.move(0, 0);
  await expect(marks('tile-no-favorite')).toHaveCount(0);
  await expect(lock(page, id)).toHaveCSS('opacity', '0');
});

test('among private photos a shown one leaves, and Undo brings it back', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const id = await newest(page, lang);
  await page.goto('/?show=private');
  await expect(tile(page, id)).toHaveCount(1);
  await press(page, id);
  await expect(tile(page, id)).toHaveCount(0);
  await undo(page);
  await expect(lock(page, id)).not.toHaveClass(/off/);
});
