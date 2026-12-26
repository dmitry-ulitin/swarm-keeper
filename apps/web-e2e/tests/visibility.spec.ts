import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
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
