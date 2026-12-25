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
  return email;
}

/** The month's section, found by its heading in the interface language. */
export function july(page: Page, lang: string, year: number) {
  const name = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, 6, 1)),
  );
  return page
    .locator(hook('month'))
    .filter({ has: page.locator('.name', { hasText: new RegExp(`^${name} ${year}$`, 'i') }) });
}
