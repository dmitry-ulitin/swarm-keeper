import type { Browser, Download, Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { fixture, uniqueJpeg, zipEntries } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

async function member(browser: Browser, lang: Lang, prefix: string): Promise<Page> {
  const context = await browser.newContext({ locale: lang, acceptDownloads: true });
  const page = await context.newPage();
  const email = uniqueEmail(prefix);
  const password = 'downloads password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
  return page;
}

async function upload(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(files);
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
}

function tile(page: Page, name: string) {
  return page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });
}

async function readyTiles(page: Page, names: string[]): Promise<void> {
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    for (const name of names) await expect(tile(page, name)).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
}

async function select(page: Page, names: string[]): Promise<void> {
  await tile(page, names[0]!).hover();
  await tile(page, names[0]!).locator(hook('tile-check')).click();
  for (const name of names.slice(1)) await tile(page, name).click();
  await expect(page.locator(hook('selection-count'))).toContainText(String(names.length));
}

/** Picks a format in the open dialog, starts, and waits for the ZIP to download. */
async function download(page: Page, format: 'original' | 'jpeg'): Promise<Download> {
  await expect(page.locator(hook('download-start'))).toBeEnabled();
  await page.locator(hook(`download-format-${format}`)).click();
  const started = page.waitForEvent('download', { timeout: 60_000 });
  await page.locator(hook('download-start')).click();
  return started;
}

test('a member downloads two photos as JPEG and finds the ZIP on Downloads', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const heic = `dl-heic-${tag}.heic`;
  const jpeg = `dl-jpeg-${tag}.jpg`;
  const page = await member(browser, lang, 'dl-jpeg');
  await upload(page, [
    { name: heic, mimeType: 'image/heic', buffer: fixture('photo.heic') },
    { name: jpeg, mimeType: 'image/jpeg', buffer: uniqueJpeg(tag) },
  ]);
  await readyTiles(page, [heic, jpeg]);
  await select(page, [heic, jpeg]);
  await page.locator(hook('selection-download')).click();
  const zip = await zipEntries(await download(page, 'jpeg'));

  const names = [...zip.keys()].sort();
  expect(names).toEqual([`dl-heic-${tag}.jpg`, jpeg].sort());
  for (const bytes of zip.values()) expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

  await page.goto('/settings/downloads');
  await expect(page.locator(hook('export-row'))).toHaveCount(1);
  await expect(page.locator(hook('export-download'))).toBeVisible();
});

test('a whole album downloads as originals', async ({ browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const names = ['a', 'b'].map((n) => `dl-album-${n}-${tag}.jpg`);
  const bytes = names.map((_, n) => uniqueJpeg(`${tag}-${n}`));
  const gallery = text(lang, 'gallery');
  const page = await member(browser, lang, 'dl-album');
  await upload(
    page,
    names.map((name, n) => ({ name, mimeType: 'image/jpeg', buffer: bytes[n]! })),
  );
  await readyTiles(page, names);
  await select(page, names);
  await page.locator(hook('selection-add')).click();
  await page.locator(hook('add-new')).click();
  await page.locator(hook('add-new-title')).fill(`Trip ${tag}`);
  await page.locator(hook('add-create')).click();
  await page.locator(hook('share-keep')).click();
  await page.getByRole('button', { name: t(gallery, 'addToAlbum.open') }).click();
  await expect(page.locator(hook('photo-link'))).toHaveCount(2);

  await page.locator(hook('album-menu')).click();
  await page.locator(hook('album-download')).click();
  const result = await download(page, 'original');
  expect(result.suggestedFilename()).toBe(`Trip ${tag}.zip`);
  const zip = await zipEntries(result);
  expect([...zip.keys()].sort()).toEqual([...names].sort());
  names.forEach((name, n) => expect(zip.get(name)?.equals(bytes[n]!)).toBe(true));
});
