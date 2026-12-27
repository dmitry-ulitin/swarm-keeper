import type { Page } from '@playwright/test';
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
