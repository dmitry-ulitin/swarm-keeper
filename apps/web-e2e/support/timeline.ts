import type { Page } from '@playwright/test';
import { createMember, signInPage, sql, uniqueEmail } from './api.js';
import { expect, hook } from './fixtures.js';

const PASSWORD = 'timeline password 2026';
/** July of every year from 1978 to 2026, twelve photos each. */
export const [FIRST, LAST, EACH] = [1978, 2026, 12];

/**
 * A fresh member with a long timeline: private photos, so no other scenario sees them. Returns
 * the member's email.
 */
export async function openLongTimeline(page: Page, lang: string): Promise<string> {
  const email = uniqueEmail('scale');
  await createMember(email, PASSWORD, lang);
  // Rows only: no bytes and no previews, the tiles stay plain. Their faces count as looked for:
  // back from the trash, hundreds would fail one by one and hold up the faces of other scenarios.
  // 'buffalo_l' is FACE_MODEL of apps/api/src/modules/assets/face-request.ts: change both.
  await sql(
    `with who as (
       select m.organization_id as family, u.id as owner
       from "user" u join member m on m.user_id = u.id where u.email = $1
     ), shot as (
       select y, n, encode(sha256(convert_to($1 || y || '-' || n, 'UTF8')), 'hex') as sha
       from generate_series($2::int, $3::int) y, generate_series(1, $4::int) n
     ), b as (
       insert into blob (family_id, sha256, size, mime, width, height, storage_key,
         processing_status, faces_status, faces_model)
       select family, sha, 1, 'image/jpeg', 4032, 3024, 'e2e/none', 'ready', 'ready', 'buffalo_l'
       from who, shot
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
  // On a phone the scale is a handle.
  await expect(page.locator(`${hook('timeline-scale')}, ${hook('scale-handle')}`)).toBeVisible();
  return email;
}

/** "July 2010", as headings and the scale name it. */
function julyName(lang: string, year: number): RegExp {
  const name = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, 6, 1)),
  );
  return new RegExp(`^${name} ${year}$`, 'i');
}

/** The month's section, found by its heading in the interface language. */
export function july(page: Page, lang: string, year: number) {
  return page
    .locator(hook('month'))
    .filter({ has: page.locator('.name', { hasText: julyName(lang, year) }) });
}

/** Goes from July of `from` to July of `year` with the scale's arrow key; returns its photos. */
export async function goTo(page: Page, lang: string, from: number, year: number) {
  const scale = page.locator(hook('timeline-scale'));
  // Without a rest, so that nothing on the way loads.
  for (let y = from; y > year; y--) await scale.press('ArrowDown');
  // Months that other scenarios share with the family are steps too.
  await expect(async () => {
    try {
      await expect(scale).toHaveAttribute('aria-valuetext', julyName(lang, year), { timeout: 300 });
    } catch (error) {
      await scale.press('ArrowDown');
      throw error;
    }
  }).toPass({ intervals: [0] });
  const photos = july(page, lang, year).locator(hook('photo-link'));
  await expect(photos).toHaveCount(EACH);
  return photos;
}
