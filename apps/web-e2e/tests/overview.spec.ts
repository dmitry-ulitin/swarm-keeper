import type { Page } from '@playwright/test';
import { createMember, signInPage, sql, uniqueEmail } from '../support/api.js';
import { fixture, uniqueJpeg } from '../support/files.js';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, LAST, goTo, july, openLongTimeline } from '../support/timeline.js';

/** The tile of a year (`YYYY`) or a month (`YYYY-MM`). */
const card = (page: Page, key: string) => page.locator(`[data-key="${key}"]`);
const yearHeading = (page: Page, year: number) => page.locator(`[data-year="${year}"]`);
const level = (page: Page, name: 'years' | 'months' | 'all') => page.locator(hook(`level-${name}`));

test('from a year to its photos, and Back all the way', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await level(page, 'years').click();
  await expect(level(page, 'years')).toHaveAttribute('aria-current', 'page');
  await card(page, '1990').locator('a').click();

  await expect(page).toHaveURL('/months?at=1990');
  await expect(yearHeading(page, 1990)).toBeInViewport();
  await card(page, '1990-07').locator('a').click();

  await expect(page).toHaveURL('/?at=1990-07');
  const photos = july(page, lang, 1990).locator(hook('photo-link'));
  await expect(photos).toHaveCount(EACH);
  await expect(photos.first()).toBeInViewport();

  await page.goBack();
  await expect(card(page, '1990-07')).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/\/years/);
  await expect(card(page, '1990')).toBeInViewport();
  await page.goBack();
  await expect(july(page, lang, LAST).locator(hook('photo-link')).first()).toBeInViewport();
});

test('from the timeline to the month on the screen', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await goTo(page, lang, LAST, 2010);
  await level(page, 'months').click();
  await expect(card(page, '2010-07')).toBeInViewport();
  await level(page, 'years').click();
  await expect(card(page, '2010')).toBeInViewport();
  // And back to the photos of the same month.
  await level(page, 'all').click();
  await expect(july(page, lang, 2010).locator(hook('photo-link')).first()).toBeInViewport();
});

test('the filter holds on every level', async ({ page, lang }) => {
  const email = await openLongTimeline(page, lang);
  await sql(
    `insert into favorite (family_id, user_id, asset_id, marked)
     select family_id, owner_id, id, true from asset
     where owner_id = (select id from "user" where email = $1)
       and original_name in ('1990-1.jpg', '1985-1.jpg')`,
    [email],
  );
  await page.goto('/years?favorite=yes');
  await expect(page.locator(hook('year-card'))).toHaveCount(2);
  await card(page, '1985').locator('a').click();
  await expect(page).toHaveURL('/months?favorite=yes&at=1985');
  await expect(page.locator(hook('month-card'))).toHaveCount(2);
  await card(page, '1985-07').locator('a').click();
  await expect(page).toHaveURL('/?favorite=yes&at=1985-07');
  await expect(page.locator(hook('photo-link'))).toHaveCount(2);

  // Taken off on Months, the whole archive is there, still by months.
  await level(page, 'months').click();
  await page.locator(hook('filter-chip-favorite')).click();
  await expect(page).toHaveURL('/months');
  await expect(card(page, '1986-07')).toBeAttached();
});

test('a reload stays on Months', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await page.goto('/months?at=1990');
  await expect(yearHeading(page, 1990)).toBeInViewport();
  await page.reload();
  await expect(yearHeading(page, 1990)).toBeInViewport();
  await expect(level(page, 'months')).toHaveAttribute('aria-current', 'page');
});

test('an address with a month that is not there opens at the nearest older one', async ({
  page,
  lang,
}) => {
  await openLongTimeline(page, lang);
  await page.goto('/?at=1990-03');
  await expect(july(page, lang, 1989).locator(hook('photo-link')).first()).toBeInViewport();
});

test('the keyboard keeps its place on the switch', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await level(page, 'months').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/months/);
  await expect(level(page, 'months')).toBeFocused();
  await level(page, 'all').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(hook('photo-link')).first()).toBeVisible();
  await expect(level(page, 'all')).toBeFocused();
});

test('covers are real pictures', async ({ page, lang }) => {
  const [email, password] = [uniqueEmail('covers'), 'covers password 2026'];
  await createMember(email, password, lang);
  await signInPage(page, email, password);
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles({
    name: 'cover.jpg',
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(`${email}-cover`),
  });
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  // Only what this member uploaded: others may share photos with the family.
  await expect(async () => {
    await page.goto('/years?show=mine');
    const cover = page.locator(`${hook('year-card')} img`);
    await expect(cover).toHaveCount(1, { timeout: 2_000 });
    await expect
      .poll(() => cover.evaluate((el) => (el as { naturalWidth: number }).naturalWidth), {
        timeout: 2_000,
      })
      .toBeGreaterThan(0);
  }).toPass({ timeout: 30_000 });
});

test('Back finds the place though the filter has changed since', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await page.goto('/years');
  await card(page, '1990').locator('a').click();
  await expect(yearHeading(page, 1990)).toBeInViewport();
  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-kind-video')).click();
  await page.locator(hook('filter-done')).click();
  await expect(page.locator(hook('timeline-none'))).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/years');
  await expect(card(page, '1990')).toBeInViewport();
});

test('a photo dropped on Years finds its year and becomes its cover', async ({ page, lang }) => {
  const email = await openLongTimeline(page, lang);
  await page.goto('/years?show=mine');
  const year = card(page, '2023');
  await expect(year).toContainText(String(EACH));
  await expect(year.locator('img')).toHaveCount(0);
  // Taken on 2023-07-14 (apps/api/test/fixtures/README.md); until it is read, it is from today.
  const photo = Buffer.concat([fixture('exif-orient6.jpg'), Buffer.from(email)]);
  const data = await page.evaluateHandle(`(() => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob('${photo.toString('base64')}'), (c) => c.charCodeAt(0));
    data.items.add(new File([bytes], 'IMG_0714.jpg', { type: 'image/jpeg' }));
    return data;
  })()`);
  await page.locator(hook('overview')).dispatchEvent('drop', { dataTransfer: data });
  await expect(year).toContainText(String(EACH + 1), { timeout: 55_000 });
  await expect(year.locator('img')).toBeVisible();
  await expect(card(page, String(LAST))).toContainText(String(EACH));
});
