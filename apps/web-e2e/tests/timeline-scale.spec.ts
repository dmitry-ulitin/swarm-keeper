import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { createMember, signInPage, sql, uniqueEmail } from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';

const FIXTURE = new URL('../../api/test/fixtures/exif-orient6.jpg', import.meta.url);
const PASSWORD = 'timeline password 2026';
/** July of every year from 1978 to 2026, twelve photos each. */
const [FIRST, LAST, EACH] = [1978, 2026, 12];

/** A fresh member with a long timeline: private photos, so no other scenario sees them. */
async function openLongTimeline(page: Page, lang: string): Promise<void> {
  const email = uniqueEmail('scale');
  await createMember(email, PASSWORD, lang);
  // Rows only: no bytes and no previews, the tiles stay plain.
  await sql(
    `with who as (
       select m.organization_id as family, u.id as owner
       from "user" u join member m on m.user_id = u.id where u.email = $1
     ), shot as (
       select y, n, encode(sha256(convert_to($1 || y || '-' || n, 'UTF8')), 'hex') as sha
       from generate_series($2::int, $3::int) y, generate_series(1, $4::int) n
     ), b as (
       insert into blob (family_id, sha256, size, mime, width, height, storage_key, processing_status)
       select family, sha, 1, 'image/jpeg', 4032, 3024, 'e2e/none', 'ready' from who, shot
       returning id, sha256
     )
     insert into asset
       (family_id, owner_id, blob_id, kind, original_name, taken_at_local, status, visibility)
     select family, owner, b.id, 'photo', y || '-' || n || '.jpg',
       make_timestamp(y, 7, n, 12, 0, 0), 'ready', 'private'
     from who, shot join b on b.sha256 = sha`,
    [email, FIRST, LAST, EACH],
  );
  await signInPage(page, email, PASSWORD);
  await page.goto('/');
  await expect(page.locator(hook('timeline-scale'))).toBeVisible();
}

/** The month's section, found by its heading in the interface language. */
function july(page: Page, lang: string, year: number) {
  const name = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, 6, 1)),
  );
  return page
    .locator(hook('month'))
    .filter({ has: page.locator('.name', { hasText: new RegExp(`^${name} ${year}$`, 'i') }) });
}

const ids = (page: Page) =>
  page.locator(hook('photo-link')).evaluateAll((links) => links.map((a) => a.dataset['id']!));

test('jumps to an old year and opens a photo', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  await page.locator(hook('timeline-scale')).press('End');
  const oldest = july(page, lang, FIRST);
  await expect(oldest.locator('.name')).toBeInViewport();
  await expect(oldest.locator(hook('photo-link'))).toHaveCount(EACH);
  await oldest.locator(hook('photo-link')).first().click();
  await expect(page.locator(hook('viewer'))).toBeVisible();
});

test('closing the viewer lands on the photo shown last', async ({ page, lang }) => {
  await openLongTimeline(page, lang);
  const start = july(page, lang, LAST).locator(hook('photo-link')).first();
  await start.click();
  await expect(page.locator(hook('viewer'))).toBeVisible();
  // Three years back: that month was never near the screen.
  for (let i = 0; i < EACH * 3; i++) {
    const before = page.url();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.url()).not.toBe(before);
  }
  const id = page.url().split('/').at(-1)!;
  await page.keyboard.press('Escape');
  await expect(page.locator(hook('viewer'))).toHaveCount(0);
  const tile = page.locator(`${hook('photo-link')}[data-id="${id}"]`);
  await expect(tile).toBeInViewport({ ratio: 1 });
  await expect(tile).toBeFocused();
  await expect(july(page, lang, LAST - 3).locator(`[data-id="${id}"]`)).toHaveCount(1);
});

test('a month that fails recovers', async ({ page, lang }) => {
  let failures = 0;
  await page.route(/\/api\/v1\/timeline\?.*month=1978-07/, (route) =>
    failures++ === 0 ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
  );
  await openLongTimeline(page, lang);
  await page.locator(hook('timeline-scale')).press('End');
  const oldest = july(page, lang, FIRST);
  await expect(oldest.locator(hook('month-failed'))).toBeVisible();
  await expect(july(page, lang, FIRST + 1).locator(hook('photo-link'))).toHaveCount(EACH);
  await oldest.locator(hook('month-retry')).click();
  await expect(oldest.locator(hook('photo-link'))).toHaveCount(EACH);
  await expect(page.locator(hook('month-failed'))).toHaveCount(0);
});

test('the place survives an upload', async ({ page, lang }, info) => {
  await openLongTimeline(page, lang);
  const scale = page.locator(hook('timeline-scale'));
  await scale.press('End');
  for (let year = FIRST; year < 2009; year++) await scale.press('ArrowUp');
  const section = july(page, lang, 2009);
  await expect(section.locator(hook('photo-link'))).toHaveCount(EACH);
  const tile = section.locator(hook('photo-link')).first();
  await expect(tile).toBeInViewport();
  const top = async () => (await tile.boundingBox())!.y;
  const before = await top();
  const shown = await ids(page);

  // Taken in July 2023, above what is on the screen. A fresh sha256, the same EXIF.
  const processed = page.waitForResponse(
    async (res) =>
      /\/api\/v1\/timeline\/summary$/.test(res.url()) &&
      ((await res.json()) as { months: { month: string; photos: number }[] }).months.some(
        (month) => month.month === '2023-07' && month.photos === EACH + 1,
      ),
    { timeout: 45_000 },
  );
  await page.locator(hook('upload-input')).setInputFiles({
    name: 'IMG_0614.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([
      readFileSync(FIXTURE),
      Buffer.from(`scale-${info.project.name}-${Date.now()}`),
    ]),
  });
  await processed;
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  expect(await ids(page)).toEqual(shown);
});
