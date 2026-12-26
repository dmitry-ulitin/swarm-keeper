import { BASE_URL, OWNER } from '../env.js';
import {
  clientIp,
  createMember,
  ownerSecret,
  signInPage,
  sql,
  uniqueEmail,
} from '../support/api.js';
import { expect, hook, t, test, text } from '../support/fixtures.js';

test('a member edits their name, which survives a reload, and opens their card', async ({
  page,
  lang,
}) => {
  const email = uniqueEmail('profile');
  const password = 'profile password 2026';
  await createMember(email, password, lang);
  await signInPage(page, email, password);
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/settings\/profile$/);

  await page.locator(hook('profile-name')).fill('Мария Иванова');
  await page.locator(hook('save-profile')).click();
  await expect(page.locator('[matsnackbarlabel]')).toHaveText(
    t(text(lang, 'settings'), 'profile.saved'),
  );

  await page.reload();
  await expect(page.locator(hook('profile-name'))).toHaveValue('Мария Иванова');
  await expect(page.locator(hook('save-profile'))).toBeDisabled();

  // The account's name and the card's are apart: the card keeps the one it was made with.
  await page.locator(hook('my-card')).click();
  await expect(page).toHaveURL(/\/people\/[0-9a-f-]{36}$/);
  await expect(page.locator(hook('card-name'))).toHaveText(/^Пётр/);
});

test('the owner renames the family and the Family tab shows the new name', async ({
  page,
}, info) => {
  // A family of its own: other specs, running in parallel, find OWNER.family by its name.
  const tag = `${info.project.name}-${Date.now()}`;
  const created = await sql(
    `insert into organization (id, name, slug, created_at)
     values (uuidv7(), $1, $2, now()) returning id`,
    [`Rename ${tag}`, `rename-${tag}`],
  );
  const familyId = (created.rows[0] as { id: string }).id;
  await sql(
    `insert into member (id, organization_id, user_id, role, created_at)
     select uuidv7(), $1, id, 'owner', now() from "user" where email = $2`,
    [familyId, OWNER.email],
  );
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());
  const active = await page.context().request.post('/api/auth/organization/set-active', {
    data: { organizationId: familyId },
    headers: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  expect(active.ok(), await active.text()).toBe(true);

  await page.goto('/settings/family');
  await expect(page.locator(hook('family-name'))).toHaveText(`Rename ${tag}`);
  await page.locator(hook('edit-family-name')).click();
  await page.locator(hook('family-name-input')).fill(`Renamed ${tag}`);
  await page.locator(hook('save-family-name')).click();
  await expect(page.locator(hook('family-name'))).toHaveText(`Renamed ${tag}`);
  await page.reload();
  await expect(page.locator(hook('family-name'))).toHaveText(`Renamed ${tag}`);
});

test('/family/members opens Settings → Family', async ({ page }) => {
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());
  await page.goto('/family/members');
  await expect(page).toHaveURL(/\/settings\/family$/);
  await expect(page.locator(hook('family-name'))).toBeVisible();
});
