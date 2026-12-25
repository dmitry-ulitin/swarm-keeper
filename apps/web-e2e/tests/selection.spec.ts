import type { Page } from '@playwright/test';
import { sql } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, FIRST, LAST, july, openLongTimeline } from '../support/timeline.js';

const ALL = (LAST - FIRST + 1) * EACH;

const count = (page: Page) => page.locator(hook('selection-count'));

/** Goes from the newest month to July of `year` with the scale's arrow key. */
async function goTo(page: Page, lang: string, from: number, year: number) {
  const scale = page.locator(hook('timeline-scale'));
  for (let y = from; y > year; y--) await scale.press('ArrowDown');
  const section = july(page, lang, year);
  await expect(section.locator(hook('photo-link'))).toHaveCount(EACH);
  return section.locator(hook('photo-link'));
}

/** Selects one photo with its ring, which shows under the pointer. */
async function pick(tile: ReturnType<Page['locator']>): Promise<void> {
  await tile.hover();
  await tile.locator(hook('tile-check')).click();
}

const selecting = { modifiers: ['Shift' as const] };

test('selects from one year to another, though the years between are not loaded', async ({
  page,
  lang,
}) => {
  const read = new Set<string>();
  page.on('request', (request) => {
    const month = new URL(request.url()).searchParams.get('month');
    if (month) read.add(month);
  });
  await openLongTimeline(page, lang);
  await pick((await goTo(page, lang, LAST, 2020)).first());
  await expect(count(page)).toContainText('1');
  const last = (await goTo(page, lang, 2020, 2010)).last();
  expect(read).not.toContain('2015-07');
  await last.click(selecting);
  // Other scenarios share photos with the family, and those of the years between belong here too.
  const summary = (await (await page.request.get('/api/v1/timeline/summary')).json()) as {
    months: { month: string; photos: number; videos: number }[];
  };
  const between = summary.months
    .filter(({ month }) => month >= '2010-07' && month <= '2020-07')
    .reduce((sum, month) => sum + month.photos + month.videos, 0);
  expect(between).toBeGreaterThanOrEqual(11 * EACH);
  await expect(count(page)).toHaveText(new RegExp(`\\D${between}\\s*$`));
  expect(read).toContain('2015-07');
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
});

test('selects a month, takes it out, and cancels a range', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const newest = july(page, lang, LAST);
  await newest.locator('sk-month-heading').hover();
  const ring = newest.locator(hook('group-ring'));
  await ring.click();
  await expect(count(page)).toContainText(String(EACH));
  await expect(ring).toHaveAttribute('aria-pressed', 'true');
  await ring.click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);

  // A month between never answers: the range waits until it is cancelled.
  await page.route(/\/api\/v1\/timeline\?.*month=2015-07/, () => undefined);
  await pick((await goTo(page, lang, LAST, 2020)).first());
  await (await goTo(page, lang, 2020, 2010)).last().click(selecting);
  await expect(page.locator(hook('selection-gathering'))).toBeVisible();
  await expect(count(page)).toContainText('1');
  await page.locator(hook('selection-stop')).click();
  await expect(page.locator(hook('selection-gathering'))).toHaveCount(0);
  await expect(count(page)).toHaveText(/(^|\D)1\s*$/);
});

test('goes through photos, selects and deletes without a mouse', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const tiles = july(page, lang, LAST).locator(hook('photo-link'));
  await expect(tiles).toHaveCount(EACH);
  const focused = page.locator(`${hook('photo-link')}:focus`);
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(focused).toHaveCount(1, { timeout: 100 });
  }).toPass();
  await expect(tiles.first()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tiles.nth(1)).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(count(page)).toContainText('2');
  const next = await tiles.nth(3).getAttribute('data-id');
  await page.keyboard.press('Delete');
  // The question takes the focus once it is open, on its first button.
  await expect(page.locator('mat-dialog-container button').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator(hook('trash-confirm'))).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tiles).toHaveCount(EACH - 2);
  await expect(focused).toHaveAttribute('data-id', next!);
  await page.locator('mat-snack-bar-container button').press('Enter');
  await expect(tiles).toHaveCount(EACH);

  // Enter opens the photo with the focus, and Esc comes back to it.
  await tiles.nth(3).focus();
  const opened = await tiles.nth(3).getAttribute('data-id');
  await page.keyboard.press('Enter');
  await expect(page.locator(hook('viewer'))).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
  await expect(focused).toHaveAttribute('data-id', opened!);
});

test('Select all in an album adds what is not loaded', async ({ page, lang }) => {
  const email = await openLongTimeline(page, lang);
  await sql(
    `with who as (select id from "user" where email = $1),
     made as (
       insert into album (family_id, author_id, title, visibility)
       select m.organization_id, m.user_id, 'Every July', 'private'
       from member m join who on who.id = m.user_id returning id, family_id
     )
     insert into album_asset (family_id, album_id, asset_id)
     select made.family_id, made.id, a.id from made, asset a join who on who.id = a.owner_id`,
    [email],
  );
  await page.goto('/albums');
  await page.locator(hook('album-card')).filter({ hasText: 'Every July' }).click();
  await expect(page.locator(hook('photo-link')).first()).toBeVisible();
  expect(await page.locator(hook('photo-link')).count()).toBeLessThan(ALL);
  await page.locator(hook('album-menu')).click();
  await page.locator(hook('album-select-all')).click();
  await expect(count(page)).toContainText(String(ALL));
  await expect(page.locator(hook('photo-link'))).toHaveCount(ALL);
});

test('a day in the trash is restored whole', async ({ page, lang }) => {
  const email = await openLongTimeline(page, lang);
  // Two days: one photo's year today, and more than a page of the trash the day before yesterday.
  await sql(
    `update asset set deleted_by = owner_id, deleted_at = case
       when taken_at_local < '2000-01-01' then now() else now() - interval '2 days' end
     where owner_id = (select id from "user" where email = $1)
       and taken_at_local between '1999-01-01' and '2021-01-01'`,
    [email],
  );
  await page.goto('/trash');
  const tiles = page.locator(hook('trash-tile'));
  await expect(tiles.first()).toBeVisible();
  await page.locator(hook('group-ring')).nth(1).click();
  await expect(page.locator(hook('trash-selection'))).toContainText(String(21 * EACH));
  await page.locator(hook('trash-restore')).click();
  await expect(tiles).toHaveCount(EACH);
  await page.goto('/');
  await expect(july(page, lang, LAST)).toBeVisible();
  await goTo(page, lang, LAST, 2020);
});
