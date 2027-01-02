import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { createMember, signInPage, sql, uniqueEmail } from '../support/api.js';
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
  const password = 'visibility password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
  return page;
}

function timelineTile(page: Page, name: string) {
  return page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });
}

/** Reloads the timeline until the tile of `name` is there (`count` 1) or gone (0). */
async function expectTile(page: Page, name: string, count: 0 | 1) {
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(timelineTile(page, name)).toHaveCount(count);
  }).toPass({ timeout: 60_000 });
  return timelineTile(page, name);
}

test('a member keeps an upload private, shows it to the family, hides it again', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `visibility-${tag}.jpg`;
  const a = await member(browser, lang, 'vis-a');
  const b = await member(browser, lang, 'vis-b');
  const undo = t(text(lang, 'gallery'), 'trash.undo');

  // A uploads: the file is A's alone.
  await a.goto('/upload');
  await a.locator(hook('files-input')).setInputFiles({
    name,
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(tag),
  });
  await expect(a.locator(hook('upload-share'))).toBeVisible({ timeout: 60_000 });
  await b.goto('/');
  await expect(timelineTile(b, name)).toHaveCount(0);

  // Shown to the family from the upload page: B sees it.
  await a.locator(hook('upload-share')).click();
  await expect(a.locator(hook('upload-share'))).toHaveCount(0);
  await expectTile(b, name, 1);

  // A makes it private in the viewer, then undoes: B still sees it.
  const tile = await expectTile(a, name, 1);
  await expect(tile.locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(0);
  await tile.click();
  await a.locator(hook('viewer-hide')).click();
  await expect(a.locator(hook('viewer-share'))).toBeVisible();
  await a.getByRole('button', { name: undo }).click();
  await expect(a.locator(hook('viewer-hide'))).toBeVisible();
  await expectTile(b, name, 1);

  // Private for good: the lock is on A's tile, and B no longer sees it.
  await a.locator(hook('viewer-hide')).click();
  await expect(a.locator(hook('viewer-share'))).toBeVisible();
  const locked = await expectTile(a, name, 1);
  await expect(locked.locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(1);
  await expectTile(b, name, 0);

  await a.context().close();
  await b.context().close();
});

test('a member made a viewer still finds, tags, hides and deletes what is their own', async ({
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const names = ['hides', 'deletes'].map((n) => `viewer-${n}-${tag}.jpg`) as [string, string];
  const context = await browser.newContext({ locale: lang });
  const page = await context.newPage();
  const email = uniqueEmail('viewer-own');
  const password = 'visibility password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles(
      names.map((name) => ({ name, mimeType: 'image/jpeg', buffer: uniqueJpeg(name) })),
    );
  await page.locator(hook('upload-share')).click({ timeout: 60_000 });
  await expect(page.locator(hook('upload-share'))).toHaveCount(0);

  await sql(
    `update member set role = 'viewer' where user_id = (select id from "user" where email = $1)`,
    [email],
  );
  await readyTiles(page, names);
  const [hides, deletes] = names.map((name) => tile(page, name));

  // Found by the filter, and tagged both at once.
  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-show-mine')).click();
  await page.locator(hook('filter-done')).click();
  await expect(page.locator(hook('photo-link'))).toHaveCount(2);
  await select(page, names);
  await page.locator(hook('selection-more')).click();
  await expect(page.locator(hook('selection-place'))).toBeVisible();
  await page.locator(hook('selection-tags')).click();
  await page.locator(hook('tag-field')).fill(`Own ${tag}`);
  await page.locator(hook('tag-field')).press('Enter');
  await page.locator(hook('tags-save')).click();
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);
  await page.goto(`/?tag=${encodeURIComponent(`Own ${tag}`)}`);
  await expect(page.locator(hook('photo-link'))).toHaveCount(2);
  await page.goto('/');

  await pressLock(page, names[0]);
  await expect(hides!.locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(1);
  await deletes!.click();
  await page.locator(hook('viewer-delete')).click();
  await page.locator(hook('viewer-close')).click();
  await expect(deletes!).toHaveCount(0);
  await expect(hides!).toHaveCount(1);
  await page.goto('/trash');
  await expect(
    page.locator(hook('trash-tile')).filter({ has: page.locator(`img[alt^="${names[1]},"]`) }),
  ).toHaveCount(1);
  await context.close();
});
