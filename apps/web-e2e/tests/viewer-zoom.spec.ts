import type { Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { type Lang, expect, hook, test } from '../support/fixtures.js';

const PASSWORD = 'zoom password 2026';
const WIDTH = 3000;
const PHOTO = hook('viewer-photo');
const ORIGINAL = hook('viewer-original');

/** A photo larger than its preview, 3000 by 2000: no fixture is. */
async function drawn(page: Page, text: string): Promise<Buffer> {
  const url = await page.evaluate<string>(`(() => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [${WIDTH}, 2000];
    const at = canvas.getContext('2d');
    for (let x = 0; x < 30; x++) for (let y = 0; y < 20; y++) {
      at.fillStyle = 'hsl(' + (x * 12 + y * 5) + ' 45% ' + ((x + y) % 2 ? 40 : 55) + '%)';
      at.fillRect(x * 100, y * 100, 100, 100);
    }
    at.fillStyle = 'white';
    at.font = '40px sans-serif';
    at.fillText(${JSON.stringify(text)}, 1200, 1000);
    return canvas.toDataURL('image/jpeg', 0.9);
  })()`);
  return Buffer.from(url.split(',')[1]!, 'base64');
}

/** A fresh member with two photos; the newest is open, so another one follows it. */
async function openPhoto(page: Page, lang: Lang, tag: string): Promise<void> {
  const email = uniqueEmail('zoom');
  await createMember(email, PASSWORD, lang);
  await signInPage(page, email, PASSWORD);
  await page.goto('/upload');
  const files = [];
  for (const n of [1, 2]) {
    const buffer = await drawn(page, `${tag} ${n}`);
    files.push({ name: `zoom-${n}-${tag}.jpg`, mimeType: 'image/jpeg', buffer });
  }
  await page.locator(hook('files-input')).setInputFiles(files);
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  const ready = page
    .locator(hook('photo-link'))
    .filter({ has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt*="${tag}"]`) });
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(ready).toHaveCount(2);
  }).toPass({ timeout: 60_000 });
  await ready.first().click();
  await expect(page.locator(PHOTO)).toBeVisible();
  await expect.poll(() => naturalWidth(page, PHOTO)).toBe(1440);
}

const naturalWidth = (page: Page, of: string) =>
  page.locator(of).evaluate((el) => (el as { naturalWidth: number }).naturalWidth);
/** Set on an enlarged photo only. */
const placed = (page: Page) =>
  page.locator(PHOTO).evaluate((el) => {
    const { left, width } = (el as unknown as { style: Record<string, string> }).style;
    return width ? { left: parseFloat(left!), width: parseFloat(width) } : null;
  });

test('a mouse enlarges a photo to the pixels of its original, moves it and goes back', async ({
  page,
  lang,
}, info) => {
  await openPhoto(page, lang, `${info.project.name}-${Date.now()}`);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/original')) asked.push(request.url());
  });
  const stage = (await page.locator(hook('viewer-stage')).boundingBox())!;
  const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
  await page.mouse.move(middle.x + 200, middle.y - 100);
  expect(await placed(page)).toBeNull();
  expect(asked).toEqual([]);

  await page.mouse.wheel(0, -300);
  await expect.poll(() => placed(page)).not.toBeNull();
  // Sent as an attachment, it shows in an image all the same.
  await expect(page.locator(ORIGINAL)).toBeVisible();
  expect(await naturalWidth(page, ORIGINAL)).toBe(WIDTH);
  await expect(page.locator(PHOTO)).toHaveCSS('opacity', '0');
  expect(asked).toHaveLength(1);

  await page.mouse.dblclick(middle.x, middle.y);
  await expect.poll(() => placed(page)).toBeNull();
  await page.mouse.dblclick(middle.x, middle.y);
  // One pixel on one: these projects have a density of 1.
  await expect.poll(async () => Math.round((await placed(page))?.width ?? 0)).toBe(WIDTH);
  const { left } = (await placed(page))!;
  const opened = page.url();
  await page.mouse.move(middle.x + 200, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x - 200, middle.y, { steps: 4 });
  await page.mouse.up();
  expect((await placed(page))!.left).toBeCloseTo(left - 400, 0);
  expect(page.url()).toBe(opened);
  expect(asked).toHaveLength(1);

  await page.keyboard.press('ArrowRight');
  await expect(page).not.toHaveURL(opened);
  await expect.poll(() => placed(page)).toBeNull();
  await expect(page.locator(ORIGINAL)).toHaveCount(0);

  // To the last photo: the arrow goes with the first click, and the second comes to the photo.
  const next = page.locator(hook('viewer-next'));
  let steps = 0;
  while ((await next.count()) > 0 && steps++ < 200) {
    const at = (await next.boundingBox())!;
    const from = page.url();
    await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2, { delay: 40 });
    await expect(page).not.toHaveURL(from);
    await expect(page.locator(PHOTO)).toBeVisible();
    await page.waitForTimeout(300);
  }
  await expect(next).toHaveCount(0);
  expect(await placed(page)).toBeNull();

  const zoomOut = page.locator(hook('viewer-zoom-out'));
  await expect(zoomOut).toHaveAttribute('aria-disabled', 'true');
  await page.locator(hook('viewer-zoom-in')).click();
  await expect(zoomOut).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect.poll(() => placed(page)).toBeNull();
  await expect(page.locator(hook('viewer'))).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
});

test('the bar has room for everything at any width, in the large size too', async ({
  page,
  lang,
}, info) => {
  await openPhoto(page, lang, `${info.project.name}-bar-${Date.now()}`);
  await page.evaluate("document.documentElement.dataset.size = 'large'");
  for (const width of [375, 601, 700, 961, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const last = page.locator(`${hook('viewer-download')}:visible, ${hook('viewer-more')}:visible`);
    const { x, width: wide } = (await last.boundingBox())!;
    expect(x + wide, `at ${width}`).toBeLessThanOrEqual(width);
    await expect(page.locator(hook('viewer-zoom-in'))).toBeVisible({ visible: width > 600 });
    expect((await page.locator('#viewer-title').boundingBox())!.width).toBeGreaterThan(60);
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });

  test('fingers enlarge a photo and move it, and page only when it is whole', async ({
    page,
    lang,
  }, info) => {
    await openPhoto(page, lang, `${info.project.name}-touch-${Date.now()}`);
    const opened = page.url();
    const cdp = await page.context().newCDPSession(page);
    type Finger = { x: number; y: number };
    /** Every finger goes evenly from its first place to its second. */
    const touch = async (...paths: [Finger, Finger][]) => {
      const at = (part: number) =>
        paths.map(([from, to], id) => ({
          id,
          x: from.x + (to.x - from.x) * part,
          y: from.y + (to.y - from.y) * part,
        }));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 8) });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const y = 400;
    const swipe = () =>
      touch([
        { x: 330, y },
        { x: 60, y },
      ]);
    await expect(page.locator(hook('viewer-zoom-in'))).toBeHidden();
    // The bar is the page's own. Enlarged by it, the page can be pinched back on the photo.
    const pageScale = () => page.evaluate<number>('visualViewport.scale');
    const bar = 20;
    await touch(
      [
        { x: 60, y: bar },
        { x: 40, y: bar },
      ],
      [
        { x: 80, y: bar },
        { x: 200, y: bar },
      ],
    );
    await expect.poll(pageScale).toBeGreaterThan(1.1);
    for (let i = 0; i < 3; i++) {
      await touch(
        [
          { x: 40, y },
          { x: 170, y },
        ],
        [
          { x: 330, y },
          { x: 200, y },
        ],
      );
    }
    await expect.poll(pageScale).toBe(1);
    expect(await placed(page)).toBeNull();

    await touch(
      [
        { x: 160, y },
        { x: 40, y },
      ],
      [
        { x: 200, y },
        { x: 320, y },
      ],
    );
    await expect.poll(async () => (await placed(page))?.width ?? 0).toBeGreaterThan(900);
    await expect(page.locator(ORIGINAL)).toBeVisible();
    const { left, width } = (await placed(page))!;
    await swipe();
    await expect.poll(async () => (await placed(page))!.left).toBeLessThan(left - 200);
    expect((await placed(page))!.width).toBeCloseTo(width);
    expect(page.url()).toBe(opened);
    // The page itself has not been enlarged by the browser.
    expect(await pageScale()).toBe(1);

    await page.touchscreen.tap(180, y);
    await page.touchscreen.tap(180, y);
    await expect.poll(() => placed(page)).toBeNull();
    await page.touchscreen.tap(180, y);
    await page.waitForTimeout(400);
    expect(await placed(page)).toBeNull();
    await swipe();
    await expect(page).not.toHaveURL(opened);
    await expect.poll(() => placed(page)).toBeNull();
  });
});
