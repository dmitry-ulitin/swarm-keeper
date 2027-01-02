import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { OWNER } from '../env.js';
import { createMember, ownerSecret, signInPage, uniqueEmail } from '../support/api.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
const uniqueJpeg = (tag: string) => Buffer.concat([fixture('no-offset.jpg'), Buffer.from(tag)]);

/** A fresh account in the page's language, signed in. */
async function signedIn(page: Page, lang: Lang, prefix: string, role = 'member'): Promise<void> {
  const email = uniqueEmail(prefix);
  const password = 'trash password 2026';
  await createMember(email, password, lang, role);
  await signInPage(page, email, password);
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

/** The timeline tile (its link) of the file uploaded as `name`, once its preview is ready. */
function timelineTile(page: Page, name: string) {
  return page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });
}

async function readyTile(page: Page, name: string) {
  await page.goto('/');
  const link = timelineTile(page, name);
  await expect(async () => {
    await page.reload();
    await expect(link).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
  return link;
}

const trashTile = (page: Page, name: string) =>
  page.locator(hook('trash-tile')).filter({ has: page.locator(`img[alt^="${name},"]`) });

async function openTrash(page: Page): Promise<void> {
  await page.locator(hook('user-menu')).click();
  await page.locator(hook('menu-trash')).click();
  await expect(page).toHaveURL(/\/trash$/);
}

test('a member deletes two photos, undoes, deletes again and restores one from the trash', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const first = `trash-a-${tag}.jpg`;
  const second = `trash-b-${tag}.jpg`;
  await signedIn(page, lang, 'trash');
  await upload(page, [first, second], tag);
  const a = await readyTile(page, first);
  const b = timelineTile(page, second);
  await expect(b).toHaveCount(1);

  const select = async () => {
    // The ring shows on hover; once something is selected, a click on a tile toggles it.
    await a.hover();
    await a.locator(hook('tile-check')).click();
    await b.click();
    await expect(page.locator(hook('selection-count'))).toContainText('2');
    await expect(page).toHaveURL(/\/$/);
  };
  await select();
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-delete')).click();
  await page.locator(hook('trash-confirm')).click();
  await expect(a).toHaveCount(0);
  await expect(b).toHaveCount(0);
  await page.getByRole('button', { name: t(text(lang, 'gallery'), 'trash.undo') }).click();
  await expect(a).toHaveCount(1);
  await expect(b).toHaveCount(1);

  await select();
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-delete')).click();
  await page.locator(hook('trash-confirm')).click();
  await expect(a).toHaveCount(0);

  await openTrash(page);
  await expect(trashTile(page, first)).toHaveCount(1);
  await expect(trashTile(page, second)).toHaveCount(1);
  await expect(trashTile(page, first).locator(hook('trash-days-left'))).toHaveText(/29|30/);
  await trashTile(page, first).click();
  await page.locator(hook('trash-restore')).click();
  await expect(trashTile(page, first)).toHaveCount(0);
  await expect(trashTile(page, second)).toHaveCount(1);
  // A member does not delete forever.
  await trashTile(page, second).click();
  await expect(page.locator(hook('trash-purge'))).toHaveCount(0);
  await expect(page.locator(hook('trash-empty'))).toHaveCount(0);

  await page.goto('/');
  await expect(timelineTile(page, first)).toHaveCount(1);
  await expect(timelineTile(page, second)).toHaveCount(0);
});

test('an admin deletes from the viewer and empties the trash', async ({ page }, info) => {
  // The interface follows the account: the seeded owner's is English in both projects.
  const lang: Lang = 'en';
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `trash-owner-${tag}.jpg`;
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());
  await upload(page, [name], tag);
  await (await readyTile(page, name)).click();
  await expect(page.locator(hook('viewer'))).toBeVisible();
  await page.locator(hook('viewer-delete')).click();
  await expect(
    page.getByRole('button', { name: t(text(lang, 'gallery'), 'trash.undo') }),
  ).toBeVisible();

  await page.goto('/');
  await expect(timelineTile(page, name)).toHaveCount(0);
  await openTrash(page);
  await expect(trashTile(page, name)).toHaveCount(1);
  await page.locator(hook('trash-empty')).click();
  await page.locator(hook('trash-confirm')).click();
  await expect(page.locator(hook('trash-empty-state'))).toBeVisible();
  await expect(page.locator(hook('trash-empty-state'))).toContainText(
    t(text(lang, 'trash'), 'empty.title'),
  );
});

/** Another member puts a photo in the family's timeline, in a context of its own. */
async function photoByAnother(browser: Browser, lang: Lang, tag: string): Promise<string> {
  const context = await browser.newContext({ locale: lang });
  const page = await context.newPage();
  const name = `trash-shared-${tag}.jpg`;
  await signedIn(page, lang, 'trash-up');
  await upload(page, [name], tag);
  // Uploads are private: show it to the family, as the uploader would.
  await page.locator(hook('upload-share')).click();
  await expect(page.locator(hook('upload-share'))).toHaveCount(0);
  await readyTile(page, name);
  await context.close();
  return name;
}

test('of others’ photos a viewer may only download or star, and their own trash is empty', async ({
  page,
  lang,
  browser,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = await photoByAnother(browser, lang, tag);
  await signedIn(page, lang, 'trash-viewer', 'viewer');
  const tile = await readyTile(page, name);
  // A viewer selects photos to download them, or to star them for themselves; nothing else.
  await tile.hover();
  await tile.locator(hook('tile-check')).click();
  await expect(page.locator(hook('selection-download'))).toBeVisible();
  await expect(page.locator(hook('selection-add'))).toHaveCount(0);
  await page.locator(hook('selection-more')).click();
  await expect(page.locator(hook('selection-favorite'))).toBeVisible();
  await expect(page.locator('[mat-menu-item]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.locator(hook('selection-clear')).click();
  await page.locator(hook('user-menu')).click();
  await expect(page.locator(hook('menu-settings'))).toBeVisible();
  // The trash is there for what is the viewer's own: here nothing.
  await page.locator(hook('menu-trash')).click();
  await expect(page.locator(hook('trash-empty-state'))).toBeVisible();
  await expect(page.locator(hook('trash-tile'))).toHaveCount(0);
});
