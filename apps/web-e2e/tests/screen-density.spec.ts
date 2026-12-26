import type { Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';

/** Moves the open page to a screen of another density, as dragging the window there does. */
async function screens(page: Page) {
  // One session for all moves: each session holds its own override.
  const cdp = await page.context().newCDPSession(page);
  return async (density: number, width = 1440): Promise<void> => {
    // Emulation applies a new density to media queries only when the size changes too.
    for (const w of [width - 1, width]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w,
        height: 900,
        deviceScaleFactor: density,
        mobile: false,
      });
    }
    await expect.poll(() => page.evaluate('devicePixelRatio')).toBe(density);
  };
}

const saveHeight = async (page: Page) =>
  (await page.locator(hook('save-profile')).boundingBox())?.height;

test('compact is a step larger on a high-density screen, large is the same', async ({
  page,
  lang,
}) => {
  const email = uniqueEmail('density');
  const password = 'density password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
  await page.goto('/settings/profile');
  const screen = await screens(page);

  await screen(1);
  await expect(page.locator('body')).toHaveCSS('font-size', '13px');
  await expect.poll(() => saveHeight(page)).toBe(28);
  await screen(2);
  await expect(page.locator('body')).toHaveCSS('font-size', '14px');
  await expect.poll(() => saveHeight(page)).toBe(32);

  // On a phone the birthday's hint takes two lines in Russian and must not run into the button.
  await screen(2, 375);
  const hint = await page.locator('mat-hint').boundingBox();
  const save = await page.locator(hook('save-profile')).boundingBox();
  expect(hint!.y + hint!.height).toBeLessThanOrEqual(save!.y);

  await page.goto('/settings/appearance');
  await page.locator(hook('size-large')).click();
  await expect(page.locator('html')).toHaveAttribute('data-size', 'large');
  await page.goto('/settings/profile');
  for (const density of [1, 2]) {
    await screen(density);
    await expect(page.locator('body')).toHaveCSS('font-size', '17px');
    await expect.poll(() => saveHeight(page)).toBe(40);
  }
});
