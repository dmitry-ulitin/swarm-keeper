import { readFileSync } from 'node:fs';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { expect, hook, t, test, text } from '../support/fixtures.js';

const FIXTURE = new URL('../../api/test/fixtures/exif-orient6.jpg', import.meta.url);
/** The fixture's DateTimeOriginal is 2023-07-14 (apps/api/test/fixtures/README.md). */
const TAKEN = new Date(Date.UTC(2023, 6, 1));

test('a member uploads a photo and finds it in the timeline', async ({ page, lang }, info) => {
  // Bytes after the JPEG end marker are ignored by decoders: a fresh sha256, the same EXIF.
  const buffer = Buffer.concat([
    readFileSync(FIXTURE),
    Buffer.from(`${info.project.name}-${Date.now()}`),
  ]);
  // A member in the page's language (the interface follows the account, not the browser).
  const email = uniqueEmail('upload');
  const password = 'upload password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);

  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles({
    name: 'IMG_0614.jpg',
    mimeType: 'image/jpeg',
    buffer,
  });
  // Finished rows fold into one line; the row is gone once the worker has processed the file.
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(hook('upload-item'))).toHaveCount(0);
  // The end is announced: the summary turns into the result, and a message offers the timeline.
  await expect(page.locator(`${hook('upload-summary')}[data-state="finished"]`)).toBeVisible();
  const message = page.locator('.mat-mdc-snack-bar-container');
  await expect(message).toBeVisible();
  await expect(
    message.getByRole('button', { name: t(text(lang, 'root'), 'shell.uploadShow') }),
  ).toBeVisible();

  await page.goto('/');
  const month = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .formatToParts(TAKEN)
    .filter((part) => part.type === 'month' || part.type === 'year')
    .map((part) => part.value)
    .join(' ');
  const name = page.locator('.name', { hasText: new RegExp(`^${month}$`, 'i') });
  const section = page.locator(hook('month')).filter({ has: name });
  await expect(section).toHaveCount(1);
  await expect(async () => {
    await page.reload();
    const img = section.locator(`${hook('photo-tile')}[data-status="ready"] img`).first();
    await expect(img).toBeVisible();
    expect(
      await img.evaluate((el) => (el as { complete: boolean; naturalWidth: number }).naturalWidth),
    ).toBeGreaterThan(0);
  }).toPass({ timeout: 60_000 });

  // The timeline fills a wide window; the tile size chosen there stays on this device.
  await page.setViewportSize({ width: 1440, height: 900 });
  const timeline = page.locator(hook('timeline'));
  await expect.poll(async () => (await timeline.boundingBox())?.width).toBeGreaterThan(1300);
  const tile = section.locator(hook('photo-link')).first();
  const height = async () => Math.round((await tile.boundingBox())?.height ?? 0);
  const names = text(lang, 'root');
  const size = (name: string) => page.getByRole('radio', { name: t(names, `tiles.size.${name}`) });
  await expect(size('medium')).toBeChecked();
  await size('small').click();
  await expect.poll(height).toBeLessThanOrEqual(120);
  await size('large').click();
  await expect.poll(height).toBeGreaterThan(200);
  await page.reload();
  await expect(size('large')).toBeChecked();
  await expect.poll(height).toBeGreaterThan(200);
});
