import type { Browser, Page } from '@playwright/test';
import { createFamily, signInPage, signUp, sql, uniqueEmail } from '../support/api.js';
import { uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

const PASSWORD = 'relative password 2026';
/** What only makes sense with others in the family. */
const TOGETHER = [
  'family',
  'tile-private',
  'tile-lock',
  'album-private',
  'document-private',
  'album-visibility',
  'viewer-share',
  'viewer-hide',
  'info-visibility',
  'upload-share',
  'archive-mine',
  'archive-family',
];

/** The owner of a new family, alone in it: signed up with a passkey, so no second factor. */
async function startArchive(page: Page, lang: Lang, tag: string): Promise<void> {
  const id = await createFamily(`Архив ${tag}`, uniqueEmail('alone'), lang);
  await page.goto(`/invite/${id}`);
  await page.locator(hook('name')).fill('Ольга');
  await page.locator(hook('passkey-sign-up')).click();
  await expect(page).toHaveURL(/\/$/);
}

async function uploadPhoto(page: Page, name: string, tag: string): Promise<void> {
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles({
    name,
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(tag),
  });
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expectNothingOfFamily(page);
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(tile(page, name)).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
}

const tile = (page: Page, name: string) =>
  page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });

async function expectNothingOfFamily(page: Page): Promise<void> {
  for (const name of TOGETHER) await expect(page.locator(hook(name)), name).toHaveCount(0);
}

/** Invites from the avatar's menu; the dialog stays open for the caller to look at. */
async function openInvitation(page: Page): Promise<void> {
  await page.locator(hook('user-menu')).click();
  await page.locator(hook('menu-invite')).click();
  await expect(page).toHaveURL(/\/settings\/family$/);
  await page.locator(hook('invite')).click();
  await expect(page.locator(hook('email'))).toBeFocused();
}

async function send(page: Page, email: string): Promise<void> {
  await page.locator(hook('email')).fill(email);
  await page.locator(hook('send')).click();
  await expect(page.locator(hook('invitation'))).toContainText(email);
}

/** The invited relative signs up; returns their own window. */
async function join(browser: Browser, lang: Lang, email: string, name: string): Promise<Page> {
  const { rows } = await sql('select id from invitation where email = $1', [email]);
  await signUp({ id: rows[0].id, email, password: PASSWORD, locale: lang, name });
  const context = await browser.newContext({ locale: lang });
  const page = await context.newPage();
  await signInPage(page, email, PASSWORD);
  return page;
}

/** The tab comes back to the front after more than a minute away. */
async function comeBack(page: Page): Promise<void> {
  // A string: the test files are compiled without the DOM.
  await page.evaluate(`{
    const now = Date.now;
    Date.now = () => now() + 61_000;
    document.dispatchEvent(new Event('visibilitychange'));
  }`);
}

test('an archive of one, then a relative joins', async ({ page, browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `alone-${tag}.jpg`;
  const title = `Album ${tag}`;
  await startArchive(page, lang, tag);

  // Alone: a photo, an album, and not a word of private and family anywhere.
  await uploadPhoto(page, name, tag);
  await expectNothingOfFamily(page);
  await tile(page, name).click();
  await expect(page.locator(hook('viewer-delete'))).toBeVisible();
  await page.locator(hook('viewer-info')).click();
  await expect(page.locator(hook('info-uploader'))).toBeVisible();
  await expectNothingOfFamily(page);

  await page.goto('/albums');
  await page.locator(hook('new-album')).click();
  // The dialog takes the focus once its form is ready.
  await expect(page.locator(hook('album-title'))).toBeFocused();
  await page.locator(hook('album-title')).fill(title);
  await expectNothingOfFamily(page);
  await page.locator(hook('album-save')).click();
  await expect(page).toHaveURL(/\/albums\/[0-9a-f-]+$/);
  await page.locator(hook('album-menu')).click();
  await expect(page.locator(hook('album-rename'))).toBeVisible();
  await expect(page.locator(hook('album-make-family'))).toHaveCount(0);
  await expectNothingOfFamily(page);
  for (const [path, ready] of [
    ['/albums', 'album-card'],
    ['/documents', 'documents-empty'],
    ['/settings/downloads', 'archive-all'],
    ['/settings/profile', 'profile-name'],
  ] as const) {
    await page.goto(path);
    await expect(page.locator(hook(ready))).toBeVisible();
    await expectNothingOfFamily(page);
  }

  // Nothing was shown before, so the invitation says nothing of it.
  const email = uniqueEmail('relative');
  await openInvitation(page);
  await expect(page.locator(hook('shown-note'))).toHaveCount(0);
  await send(page, email);
  await expect(page.locator(hook('member'))).toHaveCount(0);
  await page.goto('/');
  await expect(tile(page, name)).toHaveCount(1);
  await expectNothingOfFamily(page);

  // The relative finds the usual family look, and nothing of the owner's.
  const relative = await join(browser, lang, email, 'Анна');
  await relative.goto('/');
  await expect(relative.locator(hook('family'))).toBeVisible();
  await expect(relative.locator(hook('photo-tile'))).toHaveCount(0);
  await expect(relative.locator(hook('newcomers'))).toHaveCount(0);
  await relative.goto('/albums');
  await expect(relative.locator(hook('new-album'))).toBeVisible();
  await expect(relative.locator(hook('album-card'))).toHaveCount(0);

  // The owner, on the page they left open, is told once; the locks are there.
  await comeBack(page);
  const news = page.locator(hook('newcomers'));
  await expect(news).toContainText('Анна');
  await expect(page.locator(hook('newcomers-ok'))).toBeFocused();
  await expect(page.locator(hook('family'))).toBeVisible();
  await expect(tile(page, name).locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(news).toBeVisible();
  const seen = page.waitForResponse('**/api/v1/family/newcomers/seen');
  await page.locator(hook('newcomers-ok')).click();
  expect((await seen).status()).toBe(204);
  await expect(news).toHaveCount(0);
  await page.reload();
  await expect(tile(page, name).locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(1);
  await expect(news).toHaveCount(0);

  // As the dialog said: selected, then shown to the family.
  await tile(page, name).hover();
  await tile(page, name).locator(hook('tile-check')).click();
  await page.locator(hook('selection-more')).click();
  await expect(page.locator(hook('selection-share'))).toHaveText(
    t(text(lang, 'gallery'), 'selection.share'),
  );
  await page.locator(hook('selection-share')).click();
  await expect(tile(page, name).locator(`${hook('tile-lock')}:not(.off)`)).toHaveCount(0);
  await relative.goto('/');
  await expect(tile(relative, name)).toHaveCount(1);
  await relative.context().close();
});

test('what was shown before is told before the invitation goes out', async ({
  page,
  browser,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `shown-${tag}.jpg`;
  await startArchive(page, lang, `shown ${tag}`);
  await uploadPhoto(page, name, tag);

  // As before the personal look: a photo and an album the whole family sees.
  await tile(page, name).click();
  await expect(page).toHaveURL(/\/photos\/[0-9a-f-]+$/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const shown = await page.request.post('/api/v1/assets/visibility', {
    data: { ids: [id], visibility: 'family' },
  });
  expect(shown.ok(), await shown.text()).toBe(true);
  const album = await page.request.post('/api/v1/albums', {
    data: { title: `Shown ${tag}`, visibility: 'family' },
  });
  expect(album.ok(), await album.text()).toBe(true);

  const email = uniqueEmail('relative');
  await page.goto('/');
  await openInvitation(page);
  const note = page.locator(hook('shown-note'));
  await expect(note).toContainText(lang === 'ru' ? '1 фото и 1 альбом.' : '1 photo and 1 album.');
  await page.locator(hook('shown-hide')).click();
  await expect(note).toHaveCount(0);
  await send(page, email);

  const relative = await join(browser, lang, email, 'Анна');
  await relative.goto('/albums');
  await expect(relative.locator(hook('new-album'))).toBeVisible();
  await expect(relative.locator(hook('album-card'))).toHaveCount(0);
  const timeline = await relative.request.get('/api/v1/timeline/summary');
  expect(((await timeline.json()) as { months: unknown[] }).months).toEqual([]);
  await relative.context().close();
});
