import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { pressLock, readyTiles, select, tile } from '../support/archive.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
const uniqueJpeg = (tag: string) => Buffer.concat([fixture('no-offset.jpg'), Buffer.from(tag)]);

/** A fresh member of the family in the page's language, signed in, in a context of its own. */
async function member(browser: Browser, lang: Lang, prefix: string): Promise<Page> {
  const context = await browser.newContext({ locale: lang });
  const page = await context.newPage();
  const email = uniqueEmail(prefix);
  const password = 'albums password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
  return page;
}

async function upload(page: Page, names: string[], tag: string): Promise<void> {
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(
    names.map((name, n) => ({
      name,
      mimeType: 'image/jpeg',
      buffer: uniqueJpeg(`${tag}-${n}`),
    })),
  );
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
}

const card = (page: Page, title: string) =>
  page.locator(hook('album-card')).filter({ hasText: title });

async function albumMenu(page: Page, item: string): Promise<void> {
  await page.locator(hook('album-menu')).click();
  await page.locator(hook(item)).click();
}

test('a photo made private leaves the family album, and Undo puts it back', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const [first, second] = ['a', 'b'].map((n) => `leaves-${n}-${tag}.jpg`) as [string, string];
  const title = `Lake ${tag}`;
  const gallery = text(lang, 'gallery');
  const a = await member(browser, lang, 'leaves-a');
  await upload(a, [first, second], tag);
  await readyTiles(a, [first, second]);

  // Cancelled, the question shows nothing to the family and leaves no empty album.
  await select(a, [first, second]);
  const putInto = async (answer: string) => {
    await a.locator(hook('selection-add')).click();
    await a.locator(hook('add-new')).click();
    await a.locator(hook('add-new-title')).fill(title);
    await a.locator(hook('add-create')).click();
    await a.locator(hook(answer)).click();
  };
  await putInto('share-cancel');
  await expect(a.locator(hook('share-yes'))).toHaveCount(0);
  const b = await member(browser, lang, 'leaves-b');
  await b.goto('/albums');
  await expect(
    b
      .locator(hook('new-album'))
      .or(b.locator(hook('album-card')))
      .first(),
  ).toBeVisible();
  await expect(card(b, title)).toHaveCount(0);
  await putInto('share-yes');
  await a.getByRole('button', { name: t(gallery, 'addToAlbum.open') }).click();
  await expect(a.locator(hook('photo-link'))).toHaveCount(2);

  /** What B finds in the album. */
  const seenByB = async (count: number) => {
    await expect(async () => {
      await b.goto('/albums');
      await card(b, title).click();
      await expect(b.locator(hook('photo-link'))).toHaveCount(count, { timeout: 3000 });
    }).toPass({ timeout: 20_000 });
  };
  await seenByB(2);

  // Hidden from the album's own page: the question names the album, and the photo leaves it.
  await pressLock(a, second);
  const question = a.getByRole('alertdialog');
  await expect(question).toContainText(title);
  await a.locator(hook('leave-cancel')).click();
  await expect(question).toHaveCount(0);
  await expect(a.locator(hook('photo-link'))).toHaveCount(2);
  await pressLock(a, second);
  await a.locator(hook('leave-yes')).click();
  await expect(a.locator(hook('photo-link'))).toHaveCount(1);
  await seenByB(1);
  await expect(tile(b, second)).toHaveCount(0);

  // Undo shows a photo to the family again, and in the album too.
  await pressLock(a, first);
  await a.locator(hook('leave-yes')).click();
  await expect(a.locator(hook('photo-link'))).toHaveCount(0);
  await a.getByRole('button', { name: t(gallery, 'trash.undo') }).click();
  await expect(tile(a, first)).toHaveCount(1);
  await seenByB(1);

  await a.context().close();
  await b.context().close();
});

test('a member gathers photos into an album, picks a cover, shares and deletes it', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const [first, second, third] = ['a', 'b', 'c'].map((n) => `album-${n}-${tag}.jpg`) as [
    string,
    string,
    string,
  ];
  const title = `Trip ${tag}`;
  const gallery = text(lang, 'gallery');
  const a = await member(browser, lang, 'album-a');

  // A uploads three photos, private to A, and puts two of them in a new family album.
  await upload(a, [first, second, third], tag);
  await readyTiles(a, [first, second, third]);
  await select(a, [first, second]);
  await a.locator(hook('selection-add')).click();
  await a.locator(hook('add-new')).click();
  await a.locator(hook('add-new-title')).fill(title);
  await a.locator(hook('add-create')).click();
  // Both are A's private photos: A is asked before the family sees them.
  await a.locator(hook('share-yes')).click();
  await a.getByRole('button', { name: t(gallery, 'addToAlbum.open') }).click();
  await expect(a).toHaveURL(/\/albums\/[0-9a-f-]+$/);
  const albumUrl = new URL(a.url()).pathname;
  await expect(a.locator(hook('album-title'))).toHaveText(title);
  await expect(a.locator(hook('photo-link'))).toHaveCount(2);
  await expect(tile(a, third)).toHaveCount(0);

  // In the album's viewer: page through it and make the photo that is not the cover the cover.
  await a.locator(hook('photo-link')).first().click();
  await expect(a).toHaveURL(new RegExp(`${albumUrl}/photos/[0-9a-f-]+$`));
  const firstId = new URL(a.url()).pathname.split('/').pop()!;
  await a.locator(hook('viewer-next')).click();
  await expect(a).not.toHaveURL(new RegExp(firstId));
  // The photo added first is the automatic cover and offers no Make cover: use the other one.
  await expect(a.locator(hook('viewer-previous'))).toBeVisible();
  if ((await a.locator(hook('viewer-cover')).count()) === 0) {
    await a.locator(hook('viewer-previous')).click();
    await expect(a).toHaveURL(new RegExp(firstId));
  }
  const coverId = new URL(a.url()).pathname.split('/').pop()!;
  await a.locator(hook('viewer-cover')).click();
  await expect(a.locator(hook('viewer-cover'))).toHaveCount(0);
  await a.locator(hook('viewer-close')).click();
  await expect(a).toHaveURL(new RegExp(`${albumUrl}$`));
  await a.locator(hook('nav-albums')).click();
  await expect(card(a, title).locator('img')).toHaveAttribute(
    'src',
    new RegExp(`/assets/${coverId}/thumb`),
  );

  // Take one photo out.
  await card(a, title).click();
  await tile(a, first).hover();
  await tile(a, first).locator(hook('tile-check')).click();
  await a.locator(hook('selection-remove')).click();
  await expect(a.locator(hook('photo-link'))).toHaveCount(1);

  // Private: B, another member, no longer sees the album; family again: B does.
  const b = await member(browser, lang, 'album-b');
  await b.goto('/albums');
  await expect(card(b, title)).toHaveCount(1);
  await albumMenu(a, 'album-make-private');
  const lock = a.getByRole('img', { name: t(text(lang, 'gallery'), 'albums.private') });
  await expect(lock).toBeVisible();
  await expect(async () => {
    await b.goto('/albums');
    await expect(card(b, title)).toHaveCount(0);
  }).toPass({ timeout: 10_000 });
  await albumMenu(a, 'album-make-family');
  await expect(a.locator(hook('album-private'))).toHaveCount(0);
  await expect(async () => {
    await b.goto('/albums');
    await expect(card(b, title)).toHaveCount(1);
  }).toPass({ timeout: 10_000 });

  // Deleting the album keeps the photos.
  await albumMenu(a, 'album-delete');
  await a.locator(hook('album-delete-confirm')).click();
  await expect(a).toHaveURL(/\/albums$/);
  await expect(card(a, title)).toHaveCount(0);
  await readyTiles(a, [first, second, third]);

  await a.context().close();
  await b.context().close();
});
