import type { Page } from '@playwright/test';
import { sql } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, july, openLongTimeline } from '../support/timeline.js';

/** What the member uploaded in the last 24 hours: scans of two old summers. */
const FRESH = [1990, 1985];
const IMPORT = '/?show=private&uploaded=day';

/** A long timeline uploaded two months ago, but for the photos of `FRESH`. */
async function openImport(page: Page, lang: string): Promise<void> {
  const email = await openLongTimeline(page, lang);
  await sql(
    `update asset set created_at = now() - interval '60 days'
     where owner_id = (select id from "user" where email = $1)
       and extract(year from taken_at_local) <> all($2::int[])`,
    [email, FRESH],
  );
}

const photos = (page: Page, lang: string, year: number) =>
  july(page, lang, year).locator(hook('photo-link'));

/** Exactly the months of `years` are there, whole. */
async function expectOnly(page: Page, lang: string, years: number[]): Promise<void> {
  await expect(page.locator(hook('month'))).toHaveCount(years.length);
  for (const year of years) await expect(photos(page, lang, year)).toHaveCount(EACH);
}

test('sorts out an import: filter, show a month to the family, Undo', async ({ page, lang }) => {
  await openImport(page, lang);
  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-show-private')).click();
  await page.locator(hook('filter-uploaded-day')).click();
  await page.locator(hook('filter-done')).click();
  await expect(page).toHaveURL(IMPORT);
  await expect(page.locator(hook('filter-count'))).toHaveText('2');
  await expectOnly(page, lang, FRESH);

  const month = july(page, lang, 1990);
  await month.locator('sk-month-heading').hover();
  await month.locator(hook('group-ring')).click();
  await expect(page.locator(hook('selection-count'))).toContainText(String(EACH));
  await expect(page.locator(hook('filter-chip-show'))).toBeDisabled();
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-share')).click();
  await expectOnly(page, lang, [1985]);
  // No photo is left with the family for the other scenarios to meet.
  await page.locator('mat-snack-bar-container button').click();
  await expectOnly(page, lang, FRESH);
});

test('the viewer goes on through what is left', async ({ page, lang }) => {
  await openImport(page, lang);
  await page.goto(IMPORT);
  await expectOnly(page, lang, FRESH);
  const ids = await Promise.all(
    (await photos(page, lang, 1990).all()).map((link) => link.getAttribute('data-id')),
  );
  const at = (id: string) => `/photos/${id}?show=private&uploaded=day`;
  await photos(page, lang, 1990).first().click();
  await expect(page).toHaveURL(at(ids[0]!));
  await page.locator(hook('viewer-share')).click();
  await expect(page.locator(hook('viewer-hide'))).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(at(ids[1]!));
  await expect(page.locator(hook('viewer-next'))).toBeVisible();
  await expect(page.locator(hook('viewer-previous'))).toHaveCount(0);
  await page.locator(hook('viewer-close')).click();
  await expect(page).toHaveURL(IMPORT);
  await expect(photos(page, lang, 1990)).toHaveCount(EACH - 1);
  await expect(page.locator(`${hook('photo-link')}:focus`)).toHaveAttribute('data-id', ids[1]!);
  // Undo still works from here, and the photo is back among the private ones.
  await page.locator('mat-snack-bar-container button').click();
  await expect(photos(page, lang, 1990)).toHaveCount(EACH);
});

test('the filter survives a reload and Back, and Photos in the header clears it', async ({
  page,
  lang,
}) => {
  await openImport(page, lang);
  await page.goto(IMPORT);
  await expectOnly(page, lang, FRESH);
  await page.reload();
  await expectOnly(page, lang, FRESH);
  await page.locator(hook('nav-albums')).click();
  await expect(page).toHaveURL('/albums');
  await page.goBack();
  await expect(page).toHaveURL(IMPORT);
  await expectOnly(page, lang, FRESH);
  await page.locator(hook('nav-photos')).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator(hook('filter-chip-show'))).toHaveCount(0);
  await expect(page.locator(hook('timeline-scale'))).toBeVisible();
});

test('nothing found, then Clear filter', async ({ page, lang }) => {
  await openImport(page, lang);
  await page.goto(`${IMPORT}&kind=video`);
  await expect(page.locator(hook('timeline-none'))).toBeVisible();
  await expect(page.locator(hook('timeline-empty'))).toHaveCount(0);
  await page.locator(hook('none-clear')).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator(hook('timeline-none'))).toHaveCount(0);
  await expect(page.locator(hook('timeline-scale'))).toBeVisible();
});

test('a filter chosen from the keyboard', async ({ page, lang }) => {
  await openImport(page, lang);
  const button = page.locator(hook('filter'));
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused({ timeout: 100 });
  }).toPass({ intervals: [0] });
  await page.keyboard.press('Enter');
  await expect(page.locator(hook('filter-favorite-yes'))).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(page.locator(hook('filter-show-private'))).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL('/?show=private');
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('filter-panel'))).toHaveCount(0);
  await expect(button).toBeFocused();
});
