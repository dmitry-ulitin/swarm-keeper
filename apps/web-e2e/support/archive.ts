import type { Locator, Page } from '@playwright/test';
import { BASE_URL } from '../env.js';
import { createFamily, uniqueEmail } from './api.js';
import { type Lang, expect, hook } from './fixtures.js';

/** The owner of a new family, alone in it: signed up with a passkey, so no second factor. */
export async function startArchive(page: Page, lang: Lang, tag: string): Promise<void> {
  const id = await createFamily(`Архив ${tag}`, uniqueEmail('alone'), lang);
  await page.goto(`/invite/${id}`);
  await page.locator(hook('name')).fill('Ольга');
  await page.locator(hook('passkey-sign-up')).click();
  await expect(page).toHaveURL(/\/$/);
}

/** The storage, where the previews are (S3_PUBLIC_ENDPOINT of the e2e API). */
export const STORAGE = process.env['S3_ENDPOINT']?.trim() || 'http://127.0.0.1:3900';

/** What the page asks of anybody but us. */
export function watchOutside(page: Page): string[] {
  const outside: string[] = [];
  const ours = [BASE_URL, STORAGE].map((url) => new URL(url).origin);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['blob:', 'data:'].includes(url.protocol)) return;
    if (!ours.includes(url.origin)) outside.push(request.url());
  });
  return outside;
}

/** The tile (its link) of the file uploaded as `name`, once its preview is ready. */
export function tile(page: Page, name: string): Locator {
  return page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });
}

/** Reloads the timeline until every tile in `names` is ready. */
export async function readyTiles(page: Page, names: string[]): Promise<void> {
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    for (const name of names) await expect(tile(page, name)).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
}

/** Presses the lock on a tile: an open one is there only under the mouse. */
export async function pressLock(page: Page, name: string): Promise<void> {
  await tile(page, name).hover();
  await tile(page, name).locator(hook('tile-lock')).click();
}

/** Selects the tiles of `names`: the first by its ring, the others by a click. */
export async function select(page: Page, names: string[]): Promise<void> {
  await tile(page, names[0]!).hover();
  await tile(page, names[0]!).locator(hook('tile-check')).click();
  for (const name of names.slice(1)) await tile(page, name).click();
  await expect(page.locator(hook('selection-count'))).toContainText(String(names.length));
}
