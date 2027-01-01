import type { Page } from '@playwright/test';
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
