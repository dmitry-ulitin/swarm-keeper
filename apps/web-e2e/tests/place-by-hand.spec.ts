import type { Page } from '@playwright/test';
import { startArchive, watchOutside } from '../support/archive.js';
import { uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

const TOWN = { en: 'Moscow', ru: 'Москва' };

const circles = (page: Page) => page.locator('[data-place]');
const photos = (page: Page) => page.locator(hook('photo-link'));
const snack = (page: Page) => page.locator('mat-snack-bar-container');
const save = (page: Page) => page.locator(hook('place-save'));

/** A family of one with two photos that do not say where they were taken. */
async function openArchive(page: Page, lang: Lang, run: string): Promise<void> {
  await startArchive(page, lang, run);
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(
    ['no-offset.jpg', 'no-exif.jpg'].map((name) => ({
      name,
      mimeType: 'image/jpeg',
      buffer: uniqueJpeg(`${run}-${name}`, name),
    })),
  );
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
  await expect(async () => {
    const answer = await page.request.get('/api/v1/timeline', { params: { limit: 10 } });
    const { items } = (await answer.json()) as { items: { status: string }[] };
    expect(items.map(({ status }) => status)).toEqual(['ready', 'ready']);
  }).toPass({ timeout: 60_000 });
  await page.goto('/');
  await expect(photos(page)).toHaveCount(2);
}

test('a photo gets a town in the viewer, is found by it and on the map, and gives it back', async ({
  page,
  lang,
}, info) => {
  test.setTimeout(120_000);
  const texts = text(lang, 'gallery');
  const outside = watchOutside(page);
  await openArchive(page, lang, `${info.project.name}-town-${Date.now()}`);

  await photos(page).first().click();
  await expect(page).toHaveURL(/\/photos\//);
  await page.keyboard.press('i');
  const place = page.locator(hook('info-place'));
  await expect(place).toContainText(t(texts, 'viewer.panel.setPlace'));
  await place.locator(hook('info-set-place')).click();
  await expect(save(page)).toBeDisabled();
  await page.locator(hook('place-town')).fill(TOWN[lang].slice(0, 4).toLowerCase());
  await page.locator(hook('place-town-option')).filter({ hasText: TOWN[lang] }).click();
  await expect(page.locator(hook('place-name'))).toContainText(TOWN[lang]);
  await expect(page.locator(hook('map-point'))).toBeVisible();
  await save(page).click();
  await expect(place).toContainText(TOWN[lang]);
  await expect(place).toContainText(t(texts, 'viewer.panel.byHand'));

  await place.locator(hook('info-on-map')).click();
  await expect(page).toHaveURL(/\/map\?/);
  await expect(circles(page)).toHaveCount(1);
  await page.goto('/');
  await page.locator(hook('photo-search')).fill(TOWN[lang].toLowerCase());
  await expect(photos(page)).toHaveCount(1);

  await photos(page).click();
  // Information is still open from the last time.
  await place.locator(hook('info-set-place')).click();
  await page.locator(hook('place-remove')).click();
  await expect(place).toContainText(t(texts, 'viewer.panel.setPlace'));
  await page.goto('/map');
  await expect(page.locator(hook('map-empty'))).toBeVisible();
  await expect(circles(page)).toHaveCount(0);
  expect(outside).toEqual([]);
});

test('a selection gets a point pressed on the map; Undo takes it back', async ({
  page,
  lang,
}, info) => {
  test.setTimeout(120_000);
  const outside = watchOutside(page);
  await openArchive(page, lang, `${info.project.name}-point-${Date.now()}`);
  await page.goto('/?place=none');
  await expect(photos(page)).toHaveCount(2);
  for (const at of [0, 1]) {
    await photos(page).nth(at).hover();
    await page.locator(hook('tile-check')).nth(at).click();
  }
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-place')).click();
  const canvas = page.locator('sk-place-dialog canvas');
  await expect(canvas).toBeVisible();
  // The world's middle is in the Sahara: no town near it, only degrees.
  await canvas.click();
  await expect(page.locator(hook('map-point'))).toBeVisible();
  await expect(page.locator(hook('place-name'))).toContainText(/^\s*\d+\.\d{4}, \d+\.\d{4}\s*$/);
  await save(page).click();
  await expect(snack(page)).toContainText('2');
  // They have a place now, and so are not under "No place".
  await expect(photos(page)).toHaveCount(0);
  await snack(page).locator('button').click();
  await expect(photos(page)).toHaveCount(2);
  await page.goto('/map');
  await expect(page.locator(hook('map-empty'))).toBeVisible();
  expect(outside).toEqual([]);
});
