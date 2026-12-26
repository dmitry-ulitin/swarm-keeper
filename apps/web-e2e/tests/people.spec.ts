import type { Page } from '@playwright/test';
import { BASE_URL, OWNER } from '../env.js';
import {
  clientIp,
  createFamily,
  createMember,
  ownerIn,
  ownerSecret,
  signInPage,
  sql,
  uniqueEmail,
} from '../support/api.js';
import { expect, hook, test } from '../support/fixtures.js';

const PASSWORD = 'people password 2026';

/** A phone nobody else in the archive has: as the family writes it, and as it is dialled. */
function phone() {
  const digits = String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const written = `+7 916 ${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
  return { written, dialled: `8916${digits}` };
}

async function signedIn(page: Page, lang: string, label: string, role = 'member') {
  const email = uniqueEmail(label);
  await createMember(email, PASSWORD, lang, role);
  await signInPage(page, email, PASSWORD);
}

/** A card added through the API by whoever is signed in on the page; returns its id. */
async function addPerson(page: Page, input: Record<string, unknown>): Promise<string> {
  const res = await page.context().request.post('/api/v1/people', {
    data: input,
    headers: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Adds a contact in the open form and types its value. */
async function addContact(page: Page, kind: string, value: string): Promise<void> {
  const rows = page.locator(hook('contact-row'));
  const before = await rows.count();
  await page.locator(hook('contact-add')).click();
  await page.locator(hook(`contact-add-${kind}`)).click();
  await expect(rows).toHaveCount(before + 1);
  await rows.last().locator(hook('contact-value')).fill(value);
}

const cardName = (page: Page) => page.locator(hook('card-name'));
const contacts = (page: Page) => page.locator(hook('card-contact'));

test('a person with contacts is found by phone', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Doctor ${tag}`;
  const { written, dialled } = phone();
  await signedIn(page, lang, 'people');

  await page.goto('/');
  await page.locator(hook('nav-people')).click();
  await expect(page).toHaveURL(/\/people$/);
  await page.locator(hook('person-add-card')).click();
  await page.locator(hook('form-name')).fill(name);
  await page.locator(hook('form-surname')).fill('Aibolit');
  await page.locator(hook('form-birth')).locator(hook('date-year')).fill('1929');
  await addContact(page, 'phone', written);
  await addContact(page, 'email', 'doctor@example.com');
  await addContact(page, 'address', 'Limpopo, 1\nring twice');
  await page.locator(hook('form-save')).click();

  await expect(cardName(page)).toHaveText(name);
  await expect(page).toHaveURL(/\/people\/[0-9a-f-]{36}$/);
  await expect(contacts(page)).toHaveText([
    written,
    'doctor@example.com',
    /Limpopo, 1\s+ring twice/,
  ]);
  await expect(contacts(page).first()).toHaveAttribute('href', `tel:+7${dialled.slice(1)}`);
  await expect(page.locator(hook('card'))).toContainText('1929');

  await page.locator(hook('card-back')).click();
  await page.locator(hook('people-search')).fill(dialled);
  await expect(page.locator(hook('person-row'))).toHaveCount(1);
  await expect(page.locator(hook('person-row'))).toContainText(name);
  await expect(page.locator(hook('person-row'))).toContainText('Aibolit');

  await page.locator(hook('person-row')).click();
  await page.locator(hook('card-edit')).click();
  await page.locator(hook('contact-value')).nth(1).fill('aibolit@example.com');
  await page.locator(hook('form-save')).click();
  await expect(contacts(page).nth(1)).toHaveText('aibolit@example.com');
  await page.reload();
  await expect(contacts(page)).toHaveText([written, 'aibolit@example.com', /Limpopo/]);
});

test('grandma gets her own card', async ({ page, browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `Granny Valya ${tag}`;
  const { written } = phone();
  const email = uniqueEmail('granny');
  // The seeded owner has two families: this one is where the scenarios live.
  await (await ownerIn(OWNER.family)).ctx.dispose();
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());
  await page.goto('/settings/family');
  await expect(page.locator(hook('family-name'))).toHaveText(OWNER.family);
  const id = await addPerson(page, {
    name,
    contacts: [{ kind: 'phone', type: 'mobile', label: null, value: written }],
  });

  await page.goto(`/people/${id}`);
  await page.locator(hook('card-invite')).click();
  await expect(page.locator(hook('invite-person'))).toHaveValue(id);
  await expect(page).toHaveURL(/\/settings\/family$/);
  await page.locator(hook('email')).fill(email);
  await page.locator(hook('send')).click();
  await expect(page.locator(hook('invitation')).filter({ hasText: email })).toHaveCount(1);
  const { rows } = await sql('select id from invitation where email = $1', [email]);

  const context = await browser.newContext({
    locale: lang,
    extraHTTPHeaders: { 'x-forwarded-for': clientIp() },
  });
  const hers = await context.newPage();
  await hers.goto(`/invite/${(rows[0] as { id: string }).id}`);
  await hers.locator(hook('show-password')).click();
  const password = hers.locator(hook('password'));
  await expect(password).toBeVisible();
  await hers.locator(hook('name')).fill(name);
  await password.fill(PASSWORD);
  await expect(hers.locator(hook('name'))).toHaveValue(name);
  await hers.locator(hook('submit')).click();
  await expect(hers.locator(hook('add-passkey'))).toBeVisible();

  await hers.goto('/settings/profile');
  await hers.locator(hook('my-card')).click();
  await expect(hers).toHaveURL(new RegExp(`/people/${id}$`));
  await expect(cardName(hers)).toHaveText(name);
  await expect(contacts(hers)).toHaveText([written]);
  // The one card: joining made no second one.
  await hers.goto('/people');
  await hers.locator(hook('people-search')).fill(tag);
  await expect(hers.locator(hook('person-row'))).toHaveCount(1);
  await context.close();
});

test('a viewer edits their own card only', async ({ page, browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const context = await browser.newContext({ locale: lang, baseURL: BASE_URL });
  const member = await context.newPage();
  await signedIn(member, lang, 'writer');
  const other = await addPerson(member, { name: `Uncle ${tag}` });
  await context.close();

  await signedIn(page, lang, 'viewer', 'viewer');
  await page.goto(`/people/${other}`);
  await expect(cardName(page)).toHaveText(`Uncle ${tag}`);
  await expect(page.locator(hook('card-edit'))).toHaveCount(0);
  // Nor by the form's address.
  await page.goto(`/people/${other}/edit`);
  await expect(page).toHaveURL(/\/people$/);

  await page.goto('/settings/profile');
  await page.locator(hook('my-card')).click();
  await page.locator(hook('card-edit')).click();
  await page.locator(hook('form-note')).fill(`Mine ${tag}`);
  await page.locator(hook('form-save')).click();
  await expect(page.locator(hook('card'))).toContainText(`Mine ${tag}`);
});

test('two people edit one card', async ({ page, browser, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const { written } = phone();
  await signedIn(page, lang, 'first');
  const id = await addPerson(page, { name: `Aunt ${tag}` });
  const context = await browser.newContext({ locale: lang, baseURL: BASE_URL });
  const second = await context.newPage();
  await signedIn(second, lang, 'second');
  await second.goto(`/people/${id}/edit`);
  await second.locator(hook('form-note')).fill('Call after eleven');

  await page.goto(`/people/${id}/edit`);
  await addContact(page, 'phone', written);
  await page.locator(hook('form-save')).click();
  await expect(contacts(page)).toHaveText([written]);

  await second.locator(hook('form-save')).click();
  await expect(second.locator(hook('form-changed'))).toBeVisible();
  await expect(second.locator(hook('form-note'))).toHaveValue('Call after eleven');
  await second.locator(hook('form-reload')).click();
  await expect(second.locator(hook('contact-value'))).toHaveValue(written);
  await second.locator(hook('form-note')).fill('Call after eleven');
  await second.locator(hook('form-save')).click();
  await expect(contacts(second)).toHaveText([written]);
  await expect(second.locator(hook('card'))).toContainText('Call after eleven');
  await context.close();
});

test('two members got each other’s cards, and the owner exchanges them', async ({ page, lang }) => {
  const [first, second] = [uniqueEmail('swap-a'), uniqueEmail('swap-b')];
  for (const email of [first, second]) await createMember(email, PASSWORD, lang);
  const cardOf = async (email: string) => {
    const { rows } = await sql(
      'select p.id from person p join "user" u on u.id = p.user_id where u.email = $1',
      [email],
    );
    return (rows[0] as { id: string }).id;
  };
  const [a, b] = [await cardOf(first), await cardOf(second)];
  await (await ownerIn(OWNER.family)).ctx.dispose();
  await signInPage(page, OWNER.email, OWNER.password, ownerSecret());

  await page.goto(`/people/${a}`);
  await page.locator(hook('card-account-change')).click();
  await page.locator(hook('account-option')).filter({ hasText: second }).click();
  await expect(page.locator(hook('account-warning'))).toBeVisible();
  await page.locator(hook('account-save')).click();
  await expect(page.locator(hook('account-save'))).toHaveCount(0);
  expect([await cardOf(first), await cardOf(second)]).toEqual([b, a]);
});

test('a form with changes asks before the family is switched or the session ends', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const email = uniqueEmail('unsaved');
  const family = `Unsaved ${tag}`;
  await createMember(email, PASSWORD, lang);
  await signInPage(page, email, PASSWORD);
  const second = await createFamily(family, email, lang);
  const accepted = await page.context().request.post('/api/auth/organization/accept-invitation', {
    data: { invitationId: second },
    headers: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  expect(accepted.ok(), await accepted.text()).toBe(true);

  await page.goto('/people/new');
  const name = page.locator(hook('form-name'));
  await name.fill(`Typed ${tag}`);
  const switchFamily = async () => {
    await page.locator(hook('family')).click();
    await page.locator(`${hook('family-option')}[aria-checked="false"]`).click();
  };

  const stay = async () => {
    await page.locator(hook('form-stay')).click();
    await expect(page.locator(hook('form-stay'))).toHaveCount(0);
  };

  await switchFamily();
  await stay();
  await expect(name).toHaveValue(`Typed ${tag}`);
  await page.locator(hook('user-menu')).click();
  await page.locator(hook('sign-out')).click();
  await stay();
  await expect(name).toHaveValue(`Typed ${tag}`);

  await switchFamily();
  await page.locator(hook('form-leave')).click();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.locator(hook('form-leave'))).toHaveCount(0);

  // A form without changes is no obstacle.
  await page.goto('/people/new');
  await page.locator(hook('user-menu')).click();
  await page.locator(hook('sign-out')).click();
  await expect(page).toHaveURL(/\/login$/);
});
