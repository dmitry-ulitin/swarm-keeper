import { readFile } from 'node:fs/promises';
import type { Browser, Download, Locator, Page, Request } from '@playwright/test';
import { BASE_URL, OWNER } from '../env.js';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { STORAGE, readyTiles, select, tile, watchOutside } from '../support/archive.js';
import { uniqueJpeg, zipEntries } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

/** The name every member of these scenarios has (`signUp`). */
const MEMBER = 'Пётр';

// Uploads, previews and a ZIP.
test.beforeEach(() => test.setTimeout(150_000));

/** A fresh member of the family in the page's language, signed in, in a context of its own. */
async function member(browser: Browser, lang: Lang, prefix: string): Promise<Page> {
  const context = await browser.newContext({
    locale: lang,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  const email = uniqueEmail(prefix);
  const password = 'album links password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
  return page;
}

/** A friend: a browser without a session, and everything it asks for. */
async function friend(browser: Browser, lang: Lang) {
  const context = await browser.newContext({ locale: lang, acceptDownloads: true });
  const page = await context.newPage();
  const asked: Request[] = [];
  page.on('request', (request) => asked.push(request));
  return { page, asked, outside: watchOutside(page) };
}

/**
 * Uploads `files`, shows all but the last one to the family and puts all of them into a new family
 * album, whose page is then open.
 */
async function gather(page: Page, files: Map<string, Buffer>, title: string): Promise<void> {
  const names = [...files.keys()];
  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles([...files].map(([name, buffer]) => ({ name, mimeType: 'image/jpeg', buffer })));
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
  await readyTiles(page, names);

  await select(page, names.slice(0, -1));
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-share')).click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);

  await select(page, names);
  await page.locator(hook('selection-add')).click();
  await page.locator(hook('add-new')).click();
  await page.locator(hook('add-new-title')).fill(title);
  await page.locator(hook('add-create')).click();
  await page.locator(hook('share-keep')).click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);

  await page.locator(hook('nav-albums')).click();
  await page.locator(hook('album-card')).filter({ hasText: title }).click();
  await expect(page.locator(hook('album-title'))).toHaveText(title);
  await expect(page.locator(hook('photo-link'))).toHaveCount(names.length);
}

async function showToFriends(page: Page): Promise<void> {
  await page.locator(hook('album-menu')).click();
  await page.locator(hook('album-share')).click();
}

/** The address as Copy gives it. */
async function copied(page: Page): Promise<string> {
  await page.locator(hook('share-copy')).click();
  const address = await page.locator(hook('share-url')).inputValue();
  await expect.poll(() => page.evaluate('navigator.clipboard.readText()')).toBe(address);
  return address;
}

const bytesOf = async (download: Download) => readFile(await download.path());

/** All `count` pictures are there and have loaded: a broken one is visible too. */
async function expectPictures(images: Locator, count: number): Promise<void> {
  const loaded = () =>
    images.evaluateAll((all) =>
      all.map((image) => (image as unknown as { naturalWidth: number }).naturalWidth > 0),
    );
  await expect.poll(loaded).toEqual(Array<boolean>(count).fill(true));
}

async function expectNotAvailable(page: Page, lang: Lang): Promise<void> {
  const missing = page.locator(hook('not-available'));
  await expect(missing).toContainText(t(text(lang, 'shared-album'), 'missing.title'));
  await expect(page.locator(hook('guest-tile'))).toHaveCount(0);
}

test('a friend without an account sees an album by its link and downloads it', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const files = new Map(
    ['a', 'b', 'private'].map((n) => [`friends-${n}-${tag}.jpg`, uniqueJpeg(`${tag}-${n}`)]),
  );
  const shown = [...files.keys()].slice(0, 2);
  const title = `Trip ${tag}`;
  const author = await member(browser, lang, 'links-author');
  await gather(author, files, title);
  /** Friends are told no names: the author's page says whose tile is whose. */
  const names = new Map<string | null, string>();
  for (const name of shown) names.set(await tile(author, name).getAttribute('data-id'), name);

  // The author opens the album: of its three photos the private one stays with them.
  await showToFriends(author);
  await author.locator(hook('share-open')).click();
  await expect(author.locator(hook('share-hidden'))).toContainText('1');
  const address = await copied(author);
  expect(address).toMatch(new RegExp(`^${BASE_URL}/s/[A-Za-z0-9_-]{32}$`));
  const secret = address.split('/').pop()!;
  await author.locator(hook('share-done')).click();
  await expect(author.locator(hook('album-link-open'))).toBeVisible();

  // The friend sees two photos, in the language of the browser, and nothing of the family.
  const { page, asked, outside } = await friend(browser, lang);
  const answer = await page.goto(address);
  expect(await answer!.text()).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.locator(hook('guest-tile'))).toHaveCount(2);
  await expectPictures(page.locator(hook('guest-tile')).locator('img'), 2);
  await expectPictures(page.locator(hook('cover')).locator('img'), 1);
  await expect(page.locator(hook('count'))).toContainText('2');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator(hook('download-album'))).toContainText(
    t(text(lang, 'shared-album'), 'zip.download'),
  );
  const content = await page.content();
  for (const hidden of [OWNER.family, MEMBER, ...files.keys()]) {
    expect(content).not.toContain(hidden);
  }

  // Through the viewer: the second photo, then back to the first, which is downloaded.
  const [first, second] = await page
    .locator(hook('guest-tile'))
    .evaluateAll((tiles) => tiles.map((link) => link.getAttribute('data-id')!));
  const picture = page.locator(hook('guest-viewer')).locator('img');
  const file = page.locator(hook('guest-download'));
  await page.locator(hook('guest-tile')).first().click();
  await expect(file).toHaveAttribute('href', new RegExp(`/items/${first}/file`));
  await expectPictures(picture, 1);
  await page.locator(hook('guest-next')).click();
  await expect(file).toHaveAttribute('href', new RegExp(`/items/${second}/file`));
  await expectPictures(picture, 1);
  await expect(page.locator(hook('guest-next'))).toHaveCount(0);
  await page.locator(hook('guest-previous')).click();
  // The address changes before the photo does: Download tells which one is shown.
  await expect(file).toHaveAttribute('href', new RegExp(`/items/${first}/file`));
  // Enlarged, it is the original, which comes by the link too.
  await expectPictures(picture, 1);
  await page.locator(hook('guest-zoom-in')).click();
  const original = page.locator(hook('viewer-original'));
  await expect(original).toBeVisible();
  await expect(original).toHaveAttribute('src', `/api/v1/links/${secret}/items/${first}/file`);
  await expect(page.locator(hook('viewer-photo'))).toHaveCSS('opacity', '0');
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('guest-zoom-out'))).toHaveAttribute('aria-disabled', 'true');
  const one = page.waitForEvent('download');
  await file.click();
  const photo = await one;
  const name = names.get(first!)!;
  expect(photo.suggestedFilename()).toBe(name);
  expect(await bytesOf(photo)).toEqual(files.get(name));
  await page.locator(hook('guest-close')).click();
  await expect(page).toHaveURL(address);

  // The whole album: the two photos as they were uploaded.
  const whole = page.waitForEvent('download', { timeout: 60_000 });
  await page.locator(hook('download-album')).click();
  const album = await whole;
  expect(album.suggestedFilename()).toBe(`${title}.zip`);
  const zip = await zipEntries(album);
  expect([...zip.keys()].sort()).toEqual([...shown].sort());
  for (const name of shown) expect(zip.get(name)).toEqual(files.get(name));

  // The page asked nobody but us and the storage, and for nothing of a session.
  expect(outside).toEqual([]);
  const paths = asked.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => /^\/(api\/v1\/me|api\/auth|login)\b/.test(path))).toEqual([]);

  // The storage is never told where a request comes from, and the secret in the address of the page
  // goes only to where the page itself is, for its own files.
  const sent = await Promise.all(
    asked.map(async (request) => {
      const { origin, pathname } = new URL(request.url());
      return { origin, pathname, referer: (await request.allHeaders())['referer'] };
    }),
  );
  const toStorage = sent.filter(({ origin }) => origin === new URL(STORAGE).origin);
  // At least two thumbnails, two previews, the photo and the ZIP.
  expect(toStorage.length).toBeGreaterThanOrEqual(6);
  expect(toStorage.filter(({ referer }) => referer !== undefined)).toEqual([]);
  const told = sent.filter(({ referer }) => referer?.includes(secret));
  expect(
    told.filter(({ origin, pathname }) => origin !== BASE_URL || pathname.startsWith('/api/')),
  ).toEqual([]);

  await author.context().close();
  await page.context().close();
});

test('the family sees the mark, and a link replaced or closed stops working', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const files = new Map(
    ['a', 'b', 'private'].map((n) => [`closing-${n}-${tag}.jpg`, uniqueJpeg(`${tag}-${n}`)]),
  );
  const title = `Closing ${tag}`;
  const author = await member(browser, lang, 'links-closer');
  await gather(author, files, title);
  await showToFriends(author);
  await author.locator(hook('share-open')).click();
  const old = await copied(author);

  const { page } = await friend(browser, lang);
  await page.goto(old);
  await expect(page.locator(hook('guest-tile'))).toHaveCount(2);

  // Another member sees that the album is open, and has no way to change it.
  const other = await member(browser, lang, 'links-other');
  const gallery = text(lang, 'gallery');
  await other.goto('/albums');
  const card = other.locator(hook('album-card')).filter({ hasText: title });
  await expect(card.getByRole('img', { name: t(gallery, 'share.mark') })).toBeVisible();
  await card.click();
  await expect(other.locator(hook('album-title'))).toHaveText(title);
  await expect(other.locator(hook('album-link-open'))).toHaveText(t(gallery, 'share.mark'));
  await other.locator(hook('album-menu')).click();
  await expect(other.locator(hook('album-download'))).toBeVisible();
  await expect(other.locator(hook('album-share'))).toHaveCount(0);

  // Replaced: the old address no longer works, the new one does.
  await author.locator(hook('share-replace')).click();
  await author.locator(hook('share-replace')).click();
  await expect(author.locator(hook('share-url'))).toBeVisible();
  const renewed = await copied(author);
  expect(renewed).not.toBe(old);
  await page.reload();
  await expectNotAvailable(page, lang);
  await page.goto(renewed);
  await expect(page.locator(hook('guest-tile'))).toHaveCount(2);

  // Closed while a friend looks at a photo: the next one says so, and so does a reload.
  await page.locator(hook('guest-tile')).first().click();
  await expectPictures(page.locator(hook('guest-viewer')).locator('img'), 1);
  await expect(page.locator(hook('guest-next'))).toBeVisible();
  await author.locator(hook('share-close')).click();
  await expect(author.locator(hook('album-link-open'))).toHaveCount(0);
  await page.locator(hook('guest-next')).click();
  await expectNotAvailable(page, lang);
  await page.reload();
  await expectNotAvailable(page, lang);

  await author.context().close();
  await other.context().close();
  await page.context().close();
});
