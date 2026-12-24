import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { uniqueJpeg, zipOf } from '../support/files.js';
import { expect, hook, test } from '../support/fixtures.js';

/** What the summary says when all of it is already there: 2 duplicates, 1 file skipped. */
const AGAIN = {
  en: ['2 duplicates', '1 file skipped: not photos, videos or PDFs'],
  ru: ['2 дубликата', 'пропущен 1 файл: не фото, видео или PDF'],
};

test('a member drops a ZIP and finds its photos in the timeline', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const zip = await zipOf({
    'Лето 2023/IMG_0001.jpg': uniqueJpeg(`zip-1-${tag}`),
    'Лето 2023/Закат.jpg': uniqueJpeg(`zip-2-${tag}`),
    'Лето 2023/notes.txt': Buffer.from('not a photo'),
  });
  const email = uniqueEmail('zip');
  const password = 'zip password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);

  await page.goto('/');
  await expect(page.locator(hook('timeline'))).toBeVisible();
  // A real drop needs the browser's own DataTransfer; this project has no DOM types.
  const drop = await page.evaluateHandle(`(() => {
    const bytes = Uint8Array.from(atob('${zip.toString('base64')}'), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'Лето 2023.zip', { type: 'application/zip' }));
    return data;
  })()`);
  await page.locator(hook('timeline')).dispatchEvent('drop', { dataTransfer: drop });
  await expect(page.locator(hook('upload-finished'))).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    await page.reload();
    for (const name of ['IMG_0001.jpg', 'Закат.jpg']) {
      const image = page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`);
      await expect(image).toHaveCount(1);
    }
  }).toPass({ timeout: 60_000 });

  // The same ZIP again: its photos are found, and none is sent.
  let sent = 0;
  page.on('request', (request) => (sent += request.method() === 'PUT' ? 1 : 0));
  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles({ name: 'Лето 2023.zip', mimeType: 'application/zip', buffer: zip });
  const summary = page.locator(`${hook('upload-summary')}[data-state="finished"]`);
  for (const part of AGAIN[lang]) await expect(summary).toContainText(part);
  await expect(page.locator(hook('done-collapsed'))).toHaveCount(0);
  expect(sent).toBe(0);
});
