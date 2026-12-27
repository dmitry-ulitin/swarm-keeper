import type { Browser, Locator, Page } from '@playwright/test';
import { BASE_URL } from '../env.js';
import { clientIp, signInPage, signUp, uniqueEmail } from '../support/api.js';
import { startArchive } from '../support/archive.js';
import { type FacePhoto, uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

/**
 * The real worker and the real models. Finding and grouping take their time, and the pages ask
 * again by themselves, less and less often: up to a minute apart. Nothing here reloads a page to
 * see faces.
 */
const FOUND = { timeout: 120_000 };
const PASSWORD = 'faces password 2026';

test.beforeEach(() => test.setTimeout(300_000));

/** Uploads the photos, each with bytes nobody has, and waits until all are processed. */
async function upload(page: Page, names: FacePhoto[], tag: string): Promise<void> {
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(
    names.map((name) => ({
      name: `${name}.jpg`,
      mimeType: 'image/jpeg',
      buffer: uniqueJpeg(tag, `faces/${name}.jpg`),
    })),
  );
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
}

/** New faces, as one gets there: People in the header, then the line above the list. */
async function openNewFaces(page: Page): Promise<void> {
  await page.locator(hook('nav-people')).click();
  await page.locator(hook('people-faces')).click(FOUND);
  await expect(page).toHaveURL(/\/people\/faces$/);
}

const rowsOf = (page: Page, section: 'confirm' | 'name' | 'rare') =>
  page.locator(hook(`faces-${section}-section`)).locator(hook('faces-row'));

/** Unfolds the groups of one or two faces, once every photo has been looked at. */
async function openRare(page: Page): Promise<Locator> {
  await expect(page.locator(hook('faces-rare'))).toBeVisible(FOUND);
  await expect(page.locator(hook('faces-waiting'))).toHaveCount(0, FOUND);
  await page.locator(hook('faces-rare')).click();
  const rows = rowsOf(page, 'rare');
  await expect(rows.first()).toBeVisible();
  return rows;
}

const facesIn = (row: Locator) => row.locator(hook('faces-face'));
/** By its words: the message before it may still be on its way out. */
const message = (page: Page, says: string) =>
  page.locator('mat-snack-bar-container').filter({ hasText: says });

/** Names a group of New faces. */
async function nameRow(page: Page, row: Locator, name: string): Promise<void> {
  await row.locator(hook('pick-input')).fill(name);
  await row.locator(hook('faces-name')).click();
  await expect(message(page, name)).toBeVisible();
}

/** Two photos of Eileen Collins, five others beside her on one, and her name given. */
async function nameCollins(page: Page, name: string, tag: string): Promise<void> {
  await upload(page, ['collins-1998', 'crew-1994'], tag);
  await openNewFaces(page);
  // The largest first: she is on both photos, the other five of the crew on one.
  const rows = await openRare(page);
  await expect(rows).toHaveCount(6);
  await expect(facesIn(rows.first())).toHaveCount(2);
  await expect(facesIn(rows.nth(1))).toHaveCount(1);
  await nameRow(page, rows.first(), name);
  await expect(rows).toHaveCount(5);
}

/** The one suggestion there is, once it has come. */
async function suggested(page: Page, name: string): Promise<Locator> {
  const rows = rowsOf(page, 'confirm');
  await expect(rows).toHaveCount(1, FOUND);
  await expect(rows).toContainText(name);
  return rows;
}

const pictureWidth = (picture: Locator) =>
  picture.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth);

const photoTile = (page: Page, name: FacePhoto) =>
  page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name}.jpg,"]`),
  });

/** Opens the photo from the timeline, with Information beside it. */
async function openPhoto(page: Page, name: FacePhoto): Promise<void> {
  await page.locator(hook('nav-photos')).click();
  await photoTile(page, name).click();
  await page.locator(hook('viewer-info')).click();
  await expect(page.locator(hook('photo-people'))).toBeVisible();
}

test('a person is named once', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Eileen ${tag}`;
  await startArchive(page, lang, tag);
  await nameCollins(page, name, tag);

  // Years later on the next photo, and somebody else on another.
  await upload(page, ['crew-2005', 'williams-2004'], tag);
  await openNewFaces(page);
  const row = await suggested(page, name);
  await expect(facesIn(row)).toHaveCount(1);
  await row.locator(hook('faces-yes')).click();
  await expect(message(page, name)).toBeVisible();
  await expect(rowsOf(page, 'confirm')).toHaveCount(0);

  await page.locator(hook('nav-photos')).click();
  await expect(page.locator(hook('photo-link'))).toHaveCount(4);
  await page.locator(hook('filter')).click();
  await page.locator(hook('filter-people')).getByRole('checkbox', { name }).click();
  await page.locator(hook('filter-done')).click();
  await expect(page).toHaveURL(/\/\?person=[0-9a-f-]{36}$/);
  await expect(page.locator(hook('photo-link'))).toHaveCount(3);
  await expect(photoTile(page, 'williams-2004')).toHaveCount(0);

  await page.locator(hook('nav-people')).click();
  await page.locator(hook('person-row')).filter({ hasText: name }).click();
  await expect(page.locator(hook('card-name'))).toHaveText(name);
  await expect(page.locator(hook('card-photos'))).toHaveText('3');
  const face = page.locator(`${hook('card')} header sk-person-avatar img`);
  await expect.poll(() => pictureWidth(face)).toBeGreaterThan(0);
});

/** The owner invites somebody to look only; returns their own window, signed in. */
async function inviteViewer(page: Page, browser: Browser, lang: Lang): Promise<Page> {
  const email = uniqueEmail('grandma');
  const headers = { origin: BASE_URL, 'x-forwarded-for': clientIp() };
  const api = page.context().request;
  const me = (await (await api.get('/api/v1/me')).json()) as { families: { id: string }[] };
  const invited = await api.post('/api/auth/organization/invite-member', {
    data: { email, role: 'viewer', organizationId: me.families[0]!.id, locale: lang },
    headers,
  });
  expect(invited.ok(), await invited.text()).toBe(true);
  const { id } = (await invited.json()) as { id: string };
  await signUp({ id, email, password: PASSWORD, locale: lang, name: 'Валентина' });
  // The owner would be told of the newcomer first.
  const seen = await api.post('/api/v1/family/newcomers/seen', { headers });
  expect(seen.ok(), await seen.text()).toBe(true);
  const context = await browser.newContext({ locale: lang });
  const hers = await context.newPage();
  await signInPage(hers, email, PASSWORD);
  return hers;
}

test('grandma knows', async ({ page, browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Sunita ${tag}`;
  await startArchive(page, lang, tag);
  const hers = await inviteViewer(page, browser, lang);

  // Of Sunita Williams the family sees one photo; another, with a crew, is the owner's alone.
  await upload(page, ['williams-2004'], tag);
  await page.locator(hook('upload-share')).click();
  await expect(page.locator(hook('upload-share'))).toHaveCount(0);
  await upload(page, ['crew-2012'], tag);

  // One face to sort out: nothing of the six on the owner's photo.
  await hers.goto('/people');
  await openNewFaces(hers);
  const rare = await openRare(hers);
  await expect(rare).toHaveCount(1);
  await expect(facesIn(rare)).toHaveCount(1);
  await expect(rare.locator(hook('faces-name'))).toBeVisible();
  await expect(rare.locator(hook('faces-delete'))).toHaveCount(0);

  // She says who it is on the photo itself, by a name the family has no card for.
  await openPhoto(hers, 'williams-2004');
  const person = hers.locator(hook('photo-person'));
  await expect(person).toHaveCount(1);
  await person.click();
  await hers.locator(hook('pick-input')).fill(name);
  await expect(hers.locator(hook('photo-person-delete'))).toHaveCount(0);
  await hers.locator(hook('photo-person-name')).click();
  await expect(person).toHaveText(new RegExp(name));
  await expect(hers.locator(hook('photo-person-delete'))).toHaveCount(0);

  // The owner is asked about the private photo, which her name now helps with.
  await openNewFaces(page);
  await expect(facesIn(await suggested(page, name))).toHaveCount(1);

  // She learns nothing of it: not on the page, not on the card, not in the photos.
  await hers.goto('/people/faces');
  await expect(hers.locator(hook('faces-empty'))).toBeVisible();
  await hers.goto('/people');
  await hers.locator(hook('person-row')).filter({ hasText: name }).click();
  await expect(hers.locator(hook('card-photos'))).toHaveText('1');
  await expect(hers.locator(hook('card-similar'))).toHaveCount(0);
  await hers.locator(hook('card-photos')).click();
  await expect(photoTile(hers, 'williams-2004')).toHaveCount(1);
  await expect(hers.locator(hook('photo-link'))).toHaveCount(1);
  await hers.context().close();
});

/** Where the picture itself is in the viewer: the element around it leaves bands at its sides. */
async function pictureOn(page: Page) {
  const picture = page.locator(`${hook('viewer-stage')} img`);
  await expect.poll(() => pictureWidth(picture)).toBeGreaterThan(0);
  const box = (await picture.boundingBox())!;
  const own = await picture.evaluate((el) => {
    const { naturalWidth, naturalHeight } = el as unknown as Record<string, number>;
    return { width: naturalWidth!, height: naturalHeight! };
  });
  const scale = Math.min(box.width / own.width, box.height / own.height);
  const [width, height] = [own.width * scale, own.height * scale];
  return {
    ...{ width, height },
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
  };
}

test('a face marked by hand', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Boris ${tag}`;
  await startArchive(page, lang, tag);
  await upload(page, ['williams-2004'], tag);
  await openPhoto(page, 'williams-2004');

  await page.locator(hook('mark-person')).click();
  // In a corner of the photo, where the archive finds nobody.
  await expect(page.locator(hook('face-draw'))).toBeVisible();
  const photo = await pictureOn(page);
  await page.mouse.move(photo.x + photo.width * 0.05, photo.y + photo.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(photo.x + photo.width * 0.25, photo.y + photo.height * 0.25, { steps: 5 });
  await page.mouse.up();
  await page.locator(hook('pick-input')).fill(name);
  await page.locator(hook('photo-person-name')).click();

  const person = page.locator(hook('photo-person')).filter({ hasText: name });
  const frame = page.locator(`${hook('face-frame')}[aria-label="${name}"]`);
  await expect(person).toHaveCount(1);
  await expect(message(page, name)).toBeVisible();
  await page.reload();
  await expect(person).toHaveCount(1);
  // Where it was drawn.
  await expect(frame).toBeVisible();
  const now = await pictureOn(page);
  const drawn = (await frame.boundingBox())!;
  expect((drawn.x - now.x) / now.width).toBeCloseTo(0.05, 2);
  expect((drawn.y - now.y) / now.height).toBeCloseTo(0.05, 2);
  expect(drawn.width / now.width).toBeCloseTo(0.2, 2);
  expect(drawn.height / now.height).toBeCloseTo(0.2, 2);

  await person.click();
  await page.locator(hook('photo-person-delete')).click();
  await expect(person).toHaveCount(0);
  await expect(frame).toHaveCount(0);
  await page
    .locator('mat-snack-bar-container')
    .getByRole('button', { name: t(text(lang, 'gallery'), 'trash.undo') })
    .click();
  await expect(person).toHaveCount(1);
  await expect(frame).toHaveCount(1);
});

test('no is remembered', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Eileen ${tag}`;
  await startArchive(page, lang, tag);
  await nameCollins(page, name, tag);
  await upload(page, ['crew-2005'], tag);
  await openNewFaces(page);
  const row = await suggested(page, name);
  const refused = await facesIn(row).getAttribute('data-id');
  await row.locator(hook('faces-no')).click();
  // The row asks who it is then.
  await expect(row.locator(hook('faces-name'))).toBeVisible();
  await expect(message(page, name)).toBeVisible();

  // Another photo of her is suggested, and Yes to it changes what she is compared by: every face
  // without a name is looked at again, the refused one too.
  await upload(page, ['collins-1998'], `${tag}-again`);
  await openNewFaces(page);
  const again = await suggested(page, name);
  await expect(facesIn(again)).toHaveCount(1);
  await expect(facesIn(again)).not.toHaveAttribute('data-id', refused!);
  await again.locator(hook('faces-yes')).click();
  await expect(message(page, name)).toBeVisible();

  // The very same face, on a copy of its photo with other bytes: suggested, and it alone.
  await upload(page, ['crew-2005'], `${tag}-copy`);
  await openNewFaces(page);
  const copy = await suggested(page, name);
  await expect(facesIn(copy)).toHaveCount(1);
  await expect(facesIn(copy)).not.toHaveAttribute('data-id', refused!);
  await expect(
    (await openRare(page)).locator(`${hook('faces-face')}[data-id="${refused}"]`),
  ).toHaveCount(1);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });

  test('a tap on a face takes it out of the open group', async ({ page, lang }, info) => {
    const tag = `${info.project.name}-${Date.now()}`;
    await startArchive(page, lang, tag);
    // More than a row shows until it is opened.
    for (let copy = 0; copy < 7; copy++) {
      await upload(page, ['williams-2004'], `${tag}-${copy}`);
    }
    await openNewFaces(page);
    const row = rowsOf(page, 'name');
    await expect(row).toHaveCount(1, FOUND);
    await expect(page.locator(hook('faces-waiting'))).toHaveCount(0, FOUND);
    await row.locator(hook('faces-more')).tap();
    await expect(facesIn(row)).toHaveCount(7);

    // The very middle: the way to the photo lies in the corner of the face, not over it.
    const face = facesIn(row).nth(1);
    await expect(face).toHaveAttribute('aria-pressed', 'false');
    await face.scrollIntoViewIfNeeded();
    const box = (await face.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(face).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  });
});
