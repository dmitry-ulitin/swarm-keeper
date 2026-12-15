import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { type Lang, expect, hook, test } from '../support/fixtures.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
const uniqueJpeg = (name: string, tag: string) => Buffer.concat([fixture(name), Buffer.from(tag)]);

/** An MP4 with a trailing `free` box (which every reader skips): a fresh sha256, the same video. */
function uniqueMp4(name: string, tag: string): Buffer {
  const payload = Buffer.from(tag);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write('free', 4, 'latin1');
  return Buffer.concat([fixture(name), header, payload]);
}

/** A fresh member in the page's language (the interface follows the account), signed in. */
async function signedIn(page: Page, lang: Lang, prefix: string): Promise<void> {
  const email = uniqueEmail(prefix);
  const password = 'viewer password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
}

async function upload(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
): Promise<void> {
  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles(files);
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0, { timeout: 60_000 });
}

/** The timeline tile of the file uploaded as `name`, once its preview is ready. */
async function readyTile(page: Page, name: string) {
  await page.goto('/');
  const link = page
    .locator(hook('photo-link'))
    .filter({
      has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
    });
  await expect(async () => {
    await page.reload();
    await expect(link).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
  return link;
}

test('a member opens a photo, reads its camera, pages and downloads the original', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Дача ${tag}.jpg`;
  await signedIn(page, lang, 'viewer');
  await upload(page, [
    { name, mimeType: 'image/jpeg', buffer: uniqueJpeg('exif-orient6.jpg', tag) },
    { name: `other-${tag}.jpg`, mimeType: 'image/jpeg', buffer: uniqueJpeg('no-offset.jpg', tag) },
  ]);

  await (await readyTile(page, name)).click();
  await expect(page).toHaveURL(/\/photos\/[0-9a-f-]{36}$/);
  const opened = page.url();
  await expect(page.locator(hook('viewer'))).toBeVisible();
  const photo = page.locator(hook('viewer-photo'));
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((el) => (el as { naturalWidth: number }).naturalWidth))
    .toBeGreaterThan(0);

  await page.locator(hook('viewer-info')).click();
  await expect(page.locator(hook('info-camera'))).toContainText('iPhone 15');
  await expect(page.locator(hook('info-file'))).toContainText(name);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(hook('viewer-download')).click(),
  ]);
  expect(download.suggestedFilename()).toBe(name);

  // Older photos follow (the family's, and the second upload): → shows another one.
  await page.keyboard.press('ArrowRight');
  await expect(page).not.toHaveURL(opened);
  await expect(page).toHaveURL(/\/photos\/[0-9a-f-]{36}$/);
  await page.keyboard.press('ArrowLeft');
  await expect(page).toHaveURL(opened);

  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
  await expect(page.locator(hook('timeline'))).toBeVisible();
});

test('a member plays an uploaded video', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `clip-${tag}.mp4`;
  await signedIn(page, lang, 'video');
  await upload(page, [{ name, mimeType: 'video/mp4', buffer: uniqueMp4('clip.mp4', tag) }]);

  await (await readyTile(page, name)).click();
  // The viewer asks again while the 720p rendition is made, and then shows the player.
  const video = page.locator(hook('viewer-video'));
  await expect(video).toBeVisible({ timeout: 90_000 });
  await expect
    .poll(() => video.evaluate((el) => (el as { readyState: number }).readyState), {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(1);
  expect(Math.round(await video.evaluate((el) => (el as { duration: number }).duration))).toBe(1);
});
