import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

async function signedIn(page: Page, lang: Lang): Promise<void> {
  const email = uniqueEmail('pages');
  const password = 'several pages 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
}

/** The sheets of the PDF that Download gives: how each one lies. */
async function sheets(page: Page): Promise<string[]> {
  const link = page.locator(hook('doc-download'));
  await expect(link).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const task = getDocument({ data: new Uint8Array(await readFile(await download.path())) });
  const pdf = await task.promise;
  const found: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const { width, height } = (await pdf.getPage(n)).getViewport({ scale: 1 });
    found.push(width > height ? 'landscape' : 'portrait');
  }
  await task.destroy();
  return found;
}

test('two photos become one document, whose pages are arranged, found and taken apart', async ({
  page,
  lang,
}, info) => {
  test.setTimeout(150_000);
  const tag = `${info.project.name}-${Date.now()}`;
  const gallery = text(lang, 'gallery');
  await signedIn(page, lang);

  // The front knows when it was taken and so comes first; the back has words on it.
  const [front, back] = [`front-${tag}.jpg`, `back-${tag}.jpg`];
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles([
    { name: back, mimeType: 'image/jpeg', buffer: uniqueJpeg(`${tag}b`, 'ocr-photo.jpg') },
    { name: front, mimeType: 'image/jpeg', buffer: uniqueJpeg(`${tag}f`) },
  ]);
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  const tile = (name: string) =>
    page.locator(hook('photo-link')).filter({
      has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
    });
  await expect(async () => {
    await page.goto('/');
    for (const name of [front, back]) await expect(tile(name)).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  for (const name of [front, back]) {
    await tile(name).hover();
    await tile(name).locator(hook('tile-check')).click();
  }
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-join')).click();
  for (const name of [front, back]) await expect(tile(name)).toHaveCount(0);
  const actions = page.locator(hook('snack-action'));
  await expect(actions).toHaveText([t(gallery, 'trash.undo'), t(gallery, 'documents.open')]);
  await actions.nth(1).click();

  await expect(page).toHaveURL(/\/documents\/[0-9a-f-]+$/);
  const pages = page.locator(hook('page-picture'));
  await expect(pages).toHaveCount(2);
  await expect(page.locator(hook('doc-title'))).toHaveText(`front-${tag}`);
  const pick = async (number: number, item: string) => {
    await page
      .locator(hook('page-menu'))
      .nth(number - 1)
      .click();
    await page.locator(hook(item)).click();
  };

  // The back goes first, and the front, second now, is turned on its side.
  const second = await pages.nth(1).getAttribute('src');
  await pick(2, 'page-up');
  await expect(pages.nth(0)).toHaveAttribute('src', second!);
  await pick(2, 'page-turn');
  await page.keyboard.press('Escape');
  await expect(pages.nth(1)).toHaveAttribute('src', /\/preview\?v=1$/, { timeout: 30_000 });
  expect(await sheets(page)).toEqual(['landscape', 'portrait']);

  // Found by a word of the back, at the page where it is now.
  const card = page.locator(hook('document-card')).filter({ hasText: `front-${tag}` });
  const snippet = card.locator(hook('document-snippet'));
  await expect(async () => {
    await page.goto('/documents');
    await page.locator(hook('documents-search')).fill('certificate');
    await expect(snippet).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(snippet.locator('mark')).toHaveText([/certificate/i]);
  await expect(snippet).toHaveAttribute('href', /\/original\?inline=1#page=1$/);

  // One more page, from a file.
  await card.locator(hook('document-link')).click();
  await expect(pages).toHaveCount(2);
  await page.locator(hook('add-files')).setInputFiles({
    name: `more-${tag}.jpg`,
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(`${tag}m`),
  });
  await expect(pages).toHaveCount(3, { timeout: 60_000 });
  expect(await sheets(page)).toEqual(['landscape', 'portrait', 'landscape']);

  // Apart again: the photos are photos, what was uploaded here is a document of its own.
  await page.locator(hook('doc-split')).click();
  await page.locator(hook('split-confirm')).click();
  await expect(page).toHaveURL(/\/documents$/);
  // Afresh: the list remembers what was looked for.
  await page.goto('/documents');
  // The family has documents of other scenarios too.
  const mine = page.locator(hook('document-title')).filter({ hasText: tag });
  await expect(mine).toHaveText([`more-${tag}`]);
  await page.goto('/');
  for (const name of [front, back]) await expect(tile(name)).toHaveCount(1);
});
