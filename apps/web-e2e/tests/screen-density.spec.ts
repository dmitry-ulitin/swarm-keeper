import type { Page } from '@playwright/test';
import { OWNER } from '../env.js';
import { createMember, ownerSecret, signInPage, uniqueEmail } from '../support/api.js';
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

test('a hint of two lines does not run into the next field on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());
  await page.goto('/settings/family');
  await page.locator(hook('invite')).click();
  const hint = page.locator('mat-dialog-container mat-hint');
  await expect(hint).toBeVisible();
  // The next field's label sits on its border, above its box.
  const label = page.locator('mat-form-field', { has: page.locator(hook('locale')) });
  const [above, below] = [await hint.boundingBox(), await label.locator('label').boundingBox()];
  expect(above!.y + above!.height).toBeLessThanOrEqual(below!.y);
});
