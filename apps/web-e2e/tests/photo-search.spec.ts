import type { Page, TestInfo } from '@playwright/test';
import { sql } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';
import { openLongTimeline } from '../support/timeline.js';

const tiles = (page: Page) => page.locator(hook('photo-link'));
const field = (page: Page) => page.locator(hook('photo-search'));
/** Read all at once: one by one, a tile that a search takes away meanwhile would be waited for. */
const found = (page: Page) =>
  expect.poll(() => tiles(page).evaluateAll((all) => all.map((tile) => tile.dataset['id'])));

/**
 * A long timeline where somebody is named on a photo of 1990 and one of 1985, and the first is in
 * an album too. The words are this run's own: the family is shared with other scenarios.
 */
async function openArchive(page: Page, lang: string, info: TestInfo) {
  const run = `${info.project.name.replace(/\W/g, '')}${Date.now()}`;
  const [name, title] = [`бабушка${run}`, `дача${run}`];
  const email = await openLongTimeline(page, lang);
  const { rows } = await sql(
    `with mine as (
       select id, family_id, owner_id, original_name from asset
       where owner_id = (select id from "user" where email = $1)
         and original_name in ('1990-1.jpg', '1985-1.jpg')
     ), someone as (
       insert into person (family_id, name) select distinct family_id, $2 from mine returning id
     ), face as (
       insert into face (family_id, asset_id, x, y, w, h, source, state, person_id)
       select family_id, mine.id, 0.4, 0.4, 0.2, 0.2, 'drawn', 'named', someone.id
       from mine, someone
     ), book as (
       insert into album (family_id, author_id, title, visibility)
       select distinct family_id, owner_id, $3, 'private' from mine returning id
     ), page as (
       insert into album_asset (family_id, album_id, asset_id)
       select family_id, book.id, mine.id from mine, book where original_name = '1990-1.jpg'
     )
     select id from mine order by original_name desc`,
    [email, name, `Наша ${title}`],
  );
  const [both, alone] = rows.map((row: { id: string }) => row.id) as [string, string];
  return { name, title, both, alone };
}

test('finds by a person and an album, pages through what is found, and lets go', async ({
  page,
  lang,
}, info) => {
  const { name, title, both, alone } = await openArchive(page, lang, info);
  await field(page).fill(`${title} ${name}`);
  await found(page).toEqual([both]);
  expect(new URL(page.url()).searchParams.get('q')).toBe(`${title} ${name}`);

  await field(page).fill(name.toUpperCase());
  await found(page).toEqual([both, alone]);
  await tiles(page).first().click();
  await expect(page).toHaveURL(new RegExp(`/photos/${both}`));
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(new RegExp(`/photos/${alone}`));
  await page.locator(hook('viewer-close')).click();
  await expect(page).toHaveURL(/\/\?q=/);
  await expect(field(page)).toHaveValue(name.toUpperCase());
  await found(page).toEqual([both, alone]);

  await page.reload();
  await expect(field(page)).toHaveValue(name.toUpperCase());
  await found(page).toEqual([both, alone]);
  await page.locator(hook('level-years')).click();
  await expect(page.locator(hook('year-card'))).toHaveCount(2);
  await field(page).fill(title);
  await expect(page.locator(hook('year-card'))).toHaveCount(1);
  await expect(page.locator('[data-key="1990"]')).toBeVisible();

  await field(page).fill(`${title} zzz`);
  await expect(page.locator(hook('timeline-none')).locator('h2')).toContainText(`${title} zzz`);
  await page.locator(hook('none-clear')).click();
  await expect(page).toHaveURL('/years');
  await expect(field(page)).toHaveValue('');
  await expect(field(page)).toBeFocused();
  await expect(page.locator('[data-key="2026"]')).toBeVisible();
});

test('a tile pressed right after the last letter opens, and stays open', async ({
  page,
  lang,
}, info) => {
  const { name, alone } = await openArchive(page, lang, info);
  await field(page).fill(name);
  await found(page).toContain(alone);
  await field(page).fill(`${name} zzz`);
  await page.locator(`${hook('photo-link')}[data-id="${alone}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/photos/${alone}`));
  await page.waitForTimeout(600);
  await expect(page).toHaveURL(new RegExp(`/photos/${alone}`));
  await page.locator(hook('viewer-close')).click();
  await expect(field(page)).toHaveValue(name);
});

test('on a phone the search has a row of its own when asked for', async ({ page, lang }, info) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const { title, both } = await openArchive(page, lang, info);
  await expect(field(page)).toBeHidden();
  await page.locator(hook('photo-search-open')).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(title);
  await found(page).toEqual([both]);
  await page.reload();
  await expect(field(page)).toBeVisible();
  await page.locator(hook('photo-search-clear')).click();
  await expect(page).toHaveURL('/');
  await expect(field(page)).toBeFocused();
  await page.locator(hook('photo-search-open')).click();
  await expect(field(page)).toBeHidden();
});
