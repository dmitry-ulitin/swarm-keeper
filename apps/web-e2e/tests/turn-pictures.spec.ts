import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { fixture, uniqueJpeg } from '../support/files.js';
import { type Lang, expect, hook, t, test, text } from '../support/fixtures.js';

async function signedIn(page: Page, lang: Lang, prefix: string): Promise<void> {
  const email = uniqueEmail(prefix);
  const password = 'turning password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
}

/** The picture's own size, once it is loaded. */
const sizeOf = (picture: Locator) =>
  picture.evaluate((el) => {
    const { naturalWidth, naturalHeight } = el as unknown as Record<string, number>;
    return [naturalWidth, naturalHeight];
  });

async function downloaded(page: Page, press: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent('download'), press()]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

/** A JPEG without its EXIF (APP1), so that nothing says which way is up. */
function withoutExif(jpeg: Buffer): Buffer {
  const parts = [jpeg.subarray(0, 2)];
  let at = 2;
  while (jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (jpeg[at + 1] !== 0xe1) parts.push(jpeg.subarray(at, end));
    at = end;
  }
  return Buffer.concat([...parts, jpeg.subarray(at)]);
}

test('a member turns a photo: the timeline has it turned, and both files download', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `turned-${tag}.jpg`;
  const uploaded = uniqueJpeg(tag, 'faces/crew-2005.jpg');
  await signedIn(page, lang, 'turn-photo');
  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles({ name, mimeType: 'image/jpeg', buffer: uploaded });
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  // The family has photos of other scenarios too.
  const ready = `${hook('photo-tile')}[data-status="ready"]`;
  const tile = page.locator(ready).filter({ has: page.locator(`img[alt^="${name},"]`) });
  const open = () => page.locator(hook('photo-link')).filter({ has: tile }).click();
  await expect(async () => {
    await page.goto('/');
    await expect(tile).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  const wide = (await tile.boundingBox())!;
  expect(wide.width).toBeGreaterThan(wide.height);

  await open();
  const photo = page.locator(hook('viewer-photo'));
  await expect(photo).toBeVisible();
  await page.keyboard.press('r');
  await expect(photo).toHaveAttribute('style', /rotate\(90deg\)/);
  await expect(photo).toHaveAttribute('src', /\/preview\?v=1$/, { timeout: 60_000 });
  await expect(photo).not.toHaveAttribute('style', /rotate/);
  const [width, height] = await sizeOf(photo);
  expect(width).toBeLessThan(height!);

  const choose = (file: string) => async () => {
    await page.locator(hook('viewer-download')).click();
    const label = t(text(lang, 'gallery'), `viewer.${file}`);
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  };
  const turned = await downloaded(page, choose('download'));
  expect(turned.name).toBe(name);
  expect(turned.bytes.equals(uploaded)).toBe(false);
  const original = await downloaded(page, choose('downloadOriginal'));
  expect(original.name).toBe(name);
  expect(original.bytes.equals(uploaded)).toBe(true);

  await page.locator(hook('viewer-close')).click();
  // The list behind has it at once, and after a reload.
  for (const again of [false, true]) {
    if (again) await page.reload();
    await expect(tile.locator('img')).toHaveAttribute('src', /v=1/);
    const tall = (await tile.boundingBox())!;
    expect(tall.width).toBeLessThan(tall.height);
  }

  // Three more, in a row, are all the way round: the uploaded file itself is shown again.
  await open();
  await expect(photo).toBeVisible();
  for (let i = 0; i < 3; i++) await page.locator(hook('viewer-turn')).click();
  await expect(photo).toHaveAttribute('src', /\/preview\?v=2$/, { timeout: 60_000 });
  const [across, down] = await sizeOf(photo);
  expect(across).toBeGreaterThan(down!);
  const link = page.locator(`a${hook('viewer-download')}`);
  await expect(link).toHaveAttribute('href', /\/file\?v=2$/);
  const back = await downloaded(page, () => link.click());
  expect(back.bytes.equals(uploaded)).toBe(true);
});

test('a document lying on its side is turned, read again, and found by a word', async ({
  page,
  lang,
}, info) => {
  test.setTimeout(120_000);
  const tag = `${info.project.name}-${Date.now()}`;
  await signedIn(page, lang, 'turn-document');
  await page.goto('/documents');
  await page.locator(hook('documents-file-input')).setInputFiles({
    name: `side-${tag}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([withoutExif(fixture('ocr-photo.jpg')), Buffer.from(tag)]),
  });
  const card = page.locator(hook('document-card'));
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  await card.click();
  await expect(page).toHaveURL(/\/documents\/[0-9a-f-]+$/);
  const picture = page.locator(hook('doc-preview'));
  await expect(async () => {
    await page.reload();
    await expect(picture).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  await page.locator(hook('doc-turn')).click();
  await expect(picture).toHaveAttribute('style', /rotate\(90deg\)/);
  // Left at once: the turn is not lost, and the list gets the new picture.
  await page.locator(hook('doc-back')).click();
  await expect(card.locator('img')).toHaveAttribute('src', /v=1/, { timeout: 60_000 });

  await expect(async () => {
    await page.reload();
    await page.locator(hook('documents-search')).fill('certificate');
    await expect(card).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await card.click();
  await expect(picture).toBeVisible();
  const [width, height] = await sizeOf(picture);
  expect(width).toBeGreaterThan(height!);
  await expect(page.locator(hook('doc-download-original'))).toBeVisible();
});
