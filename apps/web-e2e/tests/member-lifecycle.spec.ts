import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { BASE_URL, SECOND_FAMILY } from '../env.js';
import { clientIp, createMember, invite, signInPage, signUp, uniqueEmail } from '../support/api.js';
import { expect, hook, t, test, text } from '../support/fixtures.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** Bytes after a JPEG's end marker are ignored by decoders: a fresh sha256, the same image. */
const uniqueJpeg = (tag: string) => Buffer.concat([fixture('no-offset.jpg'), Buffer.from(tag)]);

const timelineTile = (page: Page, name: string) =>
  page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });

test('a member leaves with a private file and gets it back on return', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `leaving-${tag}.jpg`;
  const email = uniqueEmail('leaving');
  const password = 'leaving password 2026';
  // Not the family every scenario adds members to: Better Auth lets nobody accept an invitation
  // into a family of 100.
  const join = () => invite({ email, locale: lang, family: SECOND_FAMILY });
  await signUp({ id: await join(), email, password, locale: lang });
  await signInPage(page, email, password);

  await page.goto('/upload');
  await page.locator(hook('files-input')).setInputFiles({
    name,
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(tag),
  });
  await expect(page.locator(hook('upload-share'))).toBeVisible({ timeout: 60_000 });
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(timelineTile(page, name)).toHaveCount(1);
  }).toPass({ timeout: 60_000 });

  // Leave from Settings → Family: the dialog counts the one private file.
  await page.goto('/settings/family');
  await page.locator(hook('leave')).click();
  await expect(page.locator(hook('leave-files'))).toContainText('1');
  await page.locator(hook('confirm-leave')).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(hook('no-family'))).toHaveText(t(text(lang, 'gallery'), 'noFamily'));

  // Invited again and accepted: the private file is back.
  const id = await join();
  const accepted = await page.context().request.post('/api/auth/organization/accept-invitation', {
    data: { invitationId: id },
    headers: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  expect(accepted.ok(), await accepted.text()).toBe(true);
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(timelineTile(page, name)).toHaveCount(1);
  }).toPass({ timeout: 30_000 });
});

test('the language switch in Settings applies at once and survives a reload', async ({
  page,
  lang,
}) => {
  const email = uniqueEmail('appearance');
  const password = 'appearance password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
  const other = lang === 'ru' ? 'en' : 'ru';
  await page.goto('/settings/appearance');
  // The switch applies at once and saves in the background: reload only after the save.
  const saved = page.waitForResponse(
    (res) => res.url().endsWith('/api/v1/me/preferences') && res.request().method() === 'PATCH',
  );
  await page.locator(hook(`lang-${other}`)).click();
  expect((await saved).ok()).toBe(true);
  const tab = t(text(other, 'root'), 'shell.tabs.appearance');
  await expect(page.locator(hook('tab-appearance'))).toHaveText(tab);
  await page.reload();
  await expect(page.locator(hook('tab-appearance'))).toHaveText(tab);
});
