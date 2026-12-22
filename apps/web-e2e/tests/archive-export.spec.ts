import type { Page } from '@playwright/test';
import { createMember, mailText, removeMember, signInPage, uniqueEmail } from '../support/api.js';
import { uniqueJpeg, zipEntries } from '../support/files.js';
import { expect, hook, test } from '../support/fixtures.js';

const PASSWORD = 'archive password 2026';

/** Uploads the photos (they start private) and waits until each is processed. */
async function uploadReady(page: Page, files: Map<string, Buffer>): Promise<void> {
  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles([...files].map(([name, buffer]) => ({ name, mimeType: 'image/jpeg', buffer })));
  await expect(page.locator(hook('upload-share'))).toBeVisible({ timeout: 60_000 });
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    for (const name of files.keys())
      await expect(
        page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
      ).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
}

/** Downloads the only part and checks it holds each file's bytes and a sidecar for each. */
async function expectPart(page: Page, files: Map<string, Buffer>): Promise<void> {
  const part = page.locator(hook('export-part'));
  await expect(part).toHaveCount(1, { timeout: 60_000 });
  const started = page.waitForEvent('download');
  await part.click();
  const zip = await zipEntries(await started);
  expect(zip.size).toBe(files.size * 2);
  for (const [name, bytes] of files) {
    const path = [...zip.keys()].find((entry) => entry.endsWith(`/${name}`));
    expect(path).toMatch(/^\d{4}\//);
    expect(zip.get(path!)?.equals(bytes)).toBe(true);
    expect(JSON.parse(zip.get(`${path}.json`)!.toString('utf8'))).toMatchObject({
      version: 1,
      originalName: name,
      visibility: 'private',
    });
  }
}

test('a member takes everything of theirs', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const files = new Map(['a', 'b'].map((n) => [`arc-${n}-${tag}.jpg`, uniqueJpeg(`${tag}-${n}`)]));
  const email = uniqueEmail('archive');
  await createMember(email, PASSWORD, lang);
  await signInPage(page, email, PASSWORD);
  await uploadReady(page, files);

  await page.goto('/settings/downloads');
  await expect(page.locator(hook('archive-family'))).toHaveCount(0);
  await page.locator(hook('archive-mine')).click();
  await expect(page.locator(hook('archive-summary'))).toContainText('2');
  await page.locator(hook('archive-start')).click();
  await expect(page.locator(hook('export-row'))).toHaveCount(1);

  const mail = await mailText(email, /\/settings\/downloads/);
  await page.goto(/http\S+\/settings\/downloads/.exec(mail)![0]);
  await expectPart(page, files);
});

test('a removed member takes private files from the email', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const files = new Map([[`gone-${tag}.jpg`, uniqueJpeg(tag)]]);
  const email = uniqueEmail('removed');
  await createMember(email, PASSWORD, lang);
  await signInPage(page, email, PASSWORD);
  await uploadReady(page, files);

  await removeMember(email);
  await page.context().clearCookies();
  const mail = await mailText(email, /\/private-files\//);
  const link = /http\S+\/private-files\/[0-9a-f-]+/.exec(mail)![0];

  await page.goto(link);
  await expect(page).toHaveURL(/\/login/);
  await page.locator(hook('show-password')).click();
  await page.locator(hook('email')).fill(email);
  await page.locator(hook('password')).fill(PASSWORD);
  await page.locator(hook('submit')).click();
  await expect(page).toHaveURL(link);

  await page.locator(hook('private-prepare')).click();
  await expectPart(page, files);
  await mailText(email, /ready|готов/i);
});
