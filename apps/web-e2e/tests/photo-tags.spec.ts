import type { Page } from '@playwright/test';
import { BASE_URL } from '../env.js';
import { createMember, signInPage, sql, uniqueEmail } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';
import { EACH, LAST, july, openLongTimeline } from '../support/timeline.js';

const PASSWORD = 'photo tags password 2026';

const tiles = (page: Page) => page.locator(hook('photo-link'));
const tile = (page: Page, id: string) => page.locator(`${hook('photo-link')}[data-id="${id}"]`);

/** The ids of the newest month, newest first. */
async function newest(page: Page, lang: string): Promise<string[]> {
  const links = july(page, lang, LAST).locator(hook('photo-link'));
  await expect(links).toHaveCount(EACH);
  return Promise.all(
    (await links.all()).map(async (link) => (await link.getAttribute('data-id'))!),
  );
}

/** Changes the archive without the interface. */
async function send(page: Page, method: 'POST' | 'PATCH', path: string, data: object) {
  const res = await page.context().request.fetch(`/api/v1${path}`, {
    method,
    headers: { origin: BASE_URL },
    data,
  });
  expect(res.ok(), await res.text()).toBe(true);
}
const tagged = (page: Page, ids: string[], ...add: string[]) =>
  send(page, 'POST', '/assets/tags', { ids, add });

/** Opens Information, which stays open for the rest of the session. */
async function openInfo(page: Page, id: string): Promise<void> {
  await tile(page, id).click();
  await expect(page).toHaveURL(new RegExp(`/photos/${id}`));
  await page.locator(hook('viewer-info')).click();
  await expect(page.locator(hook('info-panel'))).toBeVisible();
}

/** Selects photos and opens Tags from the More menu. */
async function openTags(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    await tile(page, id).hover();
    await tile(page, id).locator(hook('tile-check')).click();
  }
  await page.locator(hook('selection-more')).click();
  await page.locator(hook('selection-tags')).click();
  await expect(page.locator(hook('tags-save'))).toBeVisible();
}

test('describes and tags a photo, presses the tag and goes back', async ({ page, lang }, info) => {
  const run = `${info.project.name}-${Date.now()}`;
  // Signs that mean something in an address. A comma ends a typed tag, so that one is put on
  // by the API, as another client may do.
  const [typed, comma] = [`b & c+ #1 50% 🌊 ${run}`, `a, b & c+ ${run}`];
  await openLongTimeline(page, lang);
  const [other, id] = (await newest(page, lang)) as [string, string];
  await tagged(page, [id], comma);
  await tagged(page, [other], `a ${run}`);

  await openInfo(page, id);
  await page.locator(hook('description-add')).click();
  await page.locator(hook('description-field')).fill('Grandpa mending the boat\nThe Volga');
  await page.locator(hook('description-save')).click();
  await expect(page.locator(hook('description-text'))).toHaveText(
    'Grandpa mending the boat\nThe Volga',
    { useInnerText: true },
  );
  await page.locator(hook('photo-tag-add')).click();
  await page.locator(hook('tag-field')).fill(typed);
  await page.locator(hook('tag-field')).press('Enter');
  await expect(page.locator(hook('photo-tag'))).toHaveCount(2);
  await page.reload();
  await expect(page.locator(hook('description-text'))).toContainText('The Volga');

  for (const tag of [typed, comma]) {
    await page.locator(hook('photo-tag'), { hasText: tag }).click();
    await expect(page.locator(hook('filter-chip-tag'))).toContainText([tag]);
    await expect(tiles(page)).toHaveCount(1);
    await page.reload();
    await expect(page.locator(hook('filter-chip-tag'))).toHaveCount(1);
    await expect(page.locator(hook('filter-chip-tag'))).toContainText(tag);
    await expect(tiles(page)).toHaveCount(1);
    await expect(tile(page, id)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`/photos/${id}`);
    await expect(page.locator(hook('photo-tag'))).toHaveCount(2);
  }
});

test('asks before a changed description is lost, and Back still leads out', async ({
  page,
  lang,
}) => {
  await openLongTimeline(page, lang);
  const [id] = (await newest(page, lang)) as [string];
  await openInfo(page, id);
  await page.locator(hook('description-add')).click();
  await page.locator(hook('description-field')).fill('Not saved yet');

  await page.goBack();
  await page.locator(hook('description-stay')).click();
  await expect(page).toHaveURL(`/photos/${id}`);
  await expect(page.locator(hook('description-field'))).toHaveValue('Not saved yet');
  await expect(page.locator(hook('description-stay'))).toHaveCount(0);
  await page.locator(hook('viewer-close')).click();
  await page.locator(hook('description-leave')).click();
  await expect(page).toHaveURL('/');
  await expect(tile(page, id)).toBeVisible();
});

test('a tag that could not be saved stays in the field; Delete on a tag keeps the photo', async ({
  page,
  lang,
}, info) => {
  const run = `${info.project.name}-${Date.now()}`;
  await openLongTimeline(page, lang);
  const [id] = (await newest(page, lang)) as [string];
  await tagged(page, [id], `Dacha ${run}`);
  await openInfo(page, id);
  await page.locator(hook('photo-tag-add')).click();
  const field = page.locator(hook('tag-field'));
  await field.fill(`Volga ${run}`);
  await page.route('**/api/v1/assets/tags', (route) => route.abort());
  await field.press('Enter');
  await expect(page.locator('mat-snack-bar-container')).toBeVisible();
  await expect(field).toHaveValue(`Volga ${run}`);
  await page.unroute('**/api/v1/assets/tags');
  await field.press('Enter');
  await expect(page.locator(hook('photo-tag'))).toHaveCount(2);
  await expect(field).toHaveValue('');

  await page.locator(hook('photo-tag-remove')).first().click();
  await expect(page.locator(hook('photo-tag'))).toHaveCount(1);
  await expect(page.locator(hook('photo-tag-remove'))).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(page).toHaveURL(`/photos/${id}`);
  await expect(page.locator(hook('photo-tag'))).toHaveCount(1);
});

test('Escape closes the suggestions first, then the field, then the viewer', async ({
  page,
  lang,
}, info) => {
  const tag = `Dacha ${info.project.name}-${Date.now()}`;
  await openLongTimeline(page, lang);
  const [id, other] = (await newest(page, lang)) as [string, string];
  await tagged(page, [other], tag);
  await openInfo(page, id);
  await page.locator(hook('photo-tag-add')).click();
  const field = page.locator(hook('tag-field'));
  await field.pressSequentially(tag.slice(0, -1));
  await expect(page.locator(hook('tag-option'))).toHaveText([tag]);
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('tag-option'))).toHaveCount(0);
  await expect(field).toHaveValue(tag.slice(0, -1));
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(page).toHaveURL(`/photos/${id}`);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/');
});

test('tags a selection, filters by it, takes the tag off, Undo', async ({ page, lang }, info) => {
  const tag = `Volga ${info.project.name}-${Date.now()}`;
  await openLongTimeline(page, lang);
  const ids = (await newest(page, lang)).slice(0, 3);
  await openTags(page, ids);
  // Typed and not entered: Save takes it too.
  await page.locator(hook('tag-field')).fill(tag);
  await page.locator(hook('tags-save')).click();
  await expect(page.locator('mat-snack-bar-container')).toContainText('3');
  await expect(page.locator(hook('selection-bar'))).toHaveCount(0);

  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-tag-row'), { hasText: tag }).locator('input').check();
  await page.locator(hook('filter-done')).click();
  await expect(tiles(page)).toHaveCount(3);

  await openTags(page, ids.slice(0, 2));
  const row = page.locator(hook('tags-row'), { hasText: tag });
  await row.locator(hook('tags-remove')).click();
  await page.locator(hook('tags-save')).click();
  await expect(tiles(page)).toHaveCount(1);
  // By its count: the message about three may still be on its way out.
  await page.locator('mat-snack-bar-container', { hasText: '2' }).locator('button').click();
  await expect(tiles(page)).toHaveCount(3);
  await page.reload();
  await expect(tiles(page)).toHaveCount(3);
});

test('renames a tag that is on a photo and on a document', async ({ page, lang }, info) => {
  const run = `${info.project.name}-${Date.now()}`;
  const [before, after] = [`Before ${run}`, `After ${run}`];
  await openLongTimeline(page, lang);
  const [photo, paper] = (await newest(page, lang)) as [string, string];
  await tagged(page, [photo, paper], before);
  await send(page, 'POST', '/assets/kind', { ids: [paper], kind: 'document' });

  await page.goto('/tags');
  const rows = page.locator(hook('tag-row'));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(before);
  await rows.locator(hook('tag-rename')).click();
  await page.locator(hook('tag-name-input')).fill(after);
  await page.locator(hook('tag-save')).click();
  await expect(rows).toContainText(after);
  await expect(rows).toHaveCount(1);

  await rows.locator(hook('tag-documents')).click();
  await expect(page.locator(hook('document-card'))).toHaveCount(1);
  await page.locator(hook('document-card')).click();
  await expect(page.locator(hook('doc-tag'))).toHaveText([after]);
  await page.goto('/tags');
  await rows.locator(hook('tag-photos')).click();
  await expect(tiles(page)).toHaveCount(1);
  await openInfo(page, photo);
  await expect(page.locator(hook('photo-tag'))).toHaveText([after]);
});

test('a viewer reads the description and tags and cannot change them', async ({
  page,
  lang,
  browser,
}, info) => {
  const tag = `Dacha ${info.project.name}-${Date.now()}`;
  await openLongTimeline(page, lang);
  const [id] = (await newest(page, lang)) as [string];
  await send(page, 'PATCH', `/assets/${id}`, { description: 'The old house' });
  await tagged(page, [id], tag);
  const show = (visibility: string) =>
    sql(
      `update asset set visibility = $2, taken_at_local = '1976-07-01 12:00:00' where id = $1::uuid`,
      [id, visibility],
    );
  const email = uniqueEmail('tags-viewer');
  await createMember(email, PASSWORD, lang, 'viewer');
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    // For the family, in a month of its own, while the scenario lasts.
    await show('family');
    const guest = await context.newPage();
    await signInPage(guest, email, PASSWORD);
    await guest.goto(`/photos/${id}`);
    await guest.locator(hook('viewer-info')).click();
    await expect(guest.locator(hook('description-text'))).toHaveText('The old house');
    await expect(guest.locator(hook('photo-tag'))).toHaveText([tag]);
    for (const control of [
      'description-edit',
      'description-add',
      'photo-tag-add',
      'photo-tag-remove',
    ]) {
      await expect(guest.locator(hook(control))).toHaveCount(0);
    }
    const refused = await context.request.post('/api/v1/assets/tags', {
      headers: { origin: BASE_URL },
      data: { ids: [id], add: ['mine'] },
    });
    expect(refused.status()).toBe(403);

    await guest.locator(hook('photo-tag')).click();
    await expect(tiles(guest)).toHaveCount(1);
    await tile(guest, id).hover();
    await tile(guest, id).locator(hook('tile-check')).click();
    await expect(guest.locator(hook('selection-bar'))).toBeVisible();
    await guest.locator(hook('selection-more')).click();
    await expect(guest.locator(hook('selection-favorite'))).toBeVisible();
    await expect(guest.locator(hook('selection-tags'))).toHaveCount(0);
  } finally {
    await show('private');
    await context.close();
  }
});

test('a tag of a private photo shows to nobody else', async ({ page, lang, browser }, info) => {
  const run = `${info.project.name}-${Date.now()}`;
  const [secret, own] = [`Secret ${run}`, `Own ${run}`];
  await openLongTimeline(page, lang);
  await tagged(page, (await newest(page, lang)).slice(0, 1), secret);

  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const guest = await context.newPage();
    await openLongTimeline(guest, lang);
    const [id] = (await newest(guest, lang)) as [string];
    await tagged(guest, [id], own);

    // Each place shows one's own tag, so it is there and read; the other one is not in it.
    await guest.goto('/tags');
    await expect(guest.locator(hook('tag-row'), { hasText: own })).toHaveCount(1);
    await expect(guest.locator(hook('tag-row'), { hasText: secret })).toHaveCount(0);

    await guest.goto('/');
    await guest.locator(hook('filter')).click();
    await guest.locator(hook('filter-tag-search')).fill(run);
    await expect(guest.locator(hook('filter-tag-row'))).toHaveText([own]);
    await guest.goto(`/?tag=${encodeURIComponent(secret)}`);
    await expect(guest.locator(hook('timeline-none'))).toBeVisible();

    await guest.goto('/');
    const [, second] = (await newest(guest, lang)) as [string, string];
    await openInfo(guest, second);
    await guest.locator(hook('photo-tag-add')).click();
    await guest.locator(hook('tag-field')).pressSequentially(run);
    await expect(guest.locator(hook('tag-option'))).toHaveText([own]);
  } finally {
    await context.close();
  }
});
