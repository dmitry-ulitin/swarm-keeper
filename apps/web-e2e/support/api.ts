import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type APIRequestContext, type Page, expect, request } from '@playwright/test';
import pg from 'pg';
import { BASE_URL, DATABASE_OWNER_URL, OWNER } from '../env.js';
import { totp } from './totp.js';

export const STATE_FILE = new URL('../.state/owner.json', import.meta.url);

/** The owner's TOTP secret, written by owner.setup.ts. */
export function ownerSecret(): string {
  return (JSON.parse(readFileSync(STATE_FILE, 'utf8')) as { secret: string }).secret;
}

/** Signs in with a password (and the TOTP code when 2FA is on); returns a cookie context. */
export async function signIn(
  email: string,
  password: string,
  secret?: string,
): Promise<APIRequestContext> {
  const ctx = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  const res = await ctx.post('/api/auth/sign-in/email', { data: { email, password } });
  expect(res.ok(), await res.text()).toBe(true);
  if ((await res.json()).twoFactorRedirect) {
    if (!secret) throw new Error(`${email} needs a second factor`);
    const verified = await ctx.post('/api/auth/two-factor/verify-totp', {
      data: { code: totp(secret) },
    });
    expect(verified.ok(), await verified.text()).toBe(true);
  }
  return ctx;
}

export const signInOwner = () => signIn(OWNER.email, OWNER.password, ownerSecret());

/** The owner's session with one of their families active. */
export async function ownerIn(name: string) {
  const ctx = await signInOwner();
  const me = (await (await ctx.get('/api/v1/me')).json()) as {
    families: { id: string; name: string }[];
  };
  const family = me.families.find((f) => f.name === name);
  if (!family) throw new Error(`No family ${name}`);
  const active = await ctx.post('/api/auth/organization/set-active', {
    data: { organizationId: family.id },
  });
  expect(active.ok(), await active.text()).toBe(true);
  return { ctx, family };
}

/** The owner removes a member of the first family. */
export async function removeMember(email: string): Promise<void> {
  const { ctx, family } = await ownerIn(OWNER.family);
  try {
    const { rows } = await sql(
      'select m.id from member m join "user" u on u.id = m.user_id where u.email = $1 and m.organization_id = $2',
      [email, family.id],
    );
    const res = await ctx.delete(`/api/v1/family/members/${rows[0].id}`);
    expect(res.ok(), await res.text()).toBe(true);
  } finally {
    await ctx.dispose();
  }
}

/** An invitation from the owner into one of their families; returns its id. */
export async function invite(input: {
  email: string;
  locale: string;
  role?: string;
  family?: string;
}) {
  const { ctx, family } = await ownerIn(input.family ?? OWNER.family);
  try {
    const res = await ctx.post('/api/auth/organization/invite-member', {
      data: {
        email: input.email,
        role: input.role ?? 'member',
        organizationId: family.id,
        locale: input.locale,
      },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return ((await res.json()) as { id: string }).id;
  } finally {
    await ctx.dispose();
  }
}

/** A member with a password, created from an invitation through the API. */
export async function createMember(
  email: string,
  password: string,
  locale: string,
  role = 'member',
) {
  await signUp({ id: await invite({ email, locale, role }), email, password, locale });
}

/** Signs up from an invitation with a password, as its form does. */
export async function signUp(o: {
  id: string;
  email: string;
  password: string;
  locale: string;
  name?: string;
}) {
  const { id, email, password, locale, name = 'Пётр' } = o;
  const ctx = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { origin: BASE_URL, 'x-forwarded-for': clientIp() },
  });
  const res = await ctx.post('/api/auth/sign-up/email', {
    data: { email, password, name, inviteToken: id, locale },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await ctx.dispose();
}

/** A new family with nobody in it yet, and the invitation of its owner; returns the invitation's id. */
export async function createFamily(name: string, email: string, locale: string): Promise<string> {
  const { rows } = await sql(
    `with family as (
       insert into organization (name, slug, created_at)
       values ($1, 'e2e-' || md5($2), now()) returning id
     )
     insert into invitation
       (organization_id, inviter_id, email, role, status, expires_at, locale, ui_size)
     select family.id, u.id, $2, 'owner', 'pending', now() + interval '7 days', $3, 'compact'
     from family, "user" u where u.email = $4
     returning id`,
    [name, email, locale, OWNER.email],
  );
  return rows[0].id;
}

export async function sql(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: DATABASE_OWNER_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

/**
 * A fresh client IP per context or page. Better Auth's rate limit stays on (3 sign-ins per
 * 10 s per IP); distinct IPs keep unrelated scenarios apart, as Caddy's x-forwarded-for does.
 * Random, not a counter: each spec file loads this module afresh, so a counter would repeat.
 */
export function clientIp(): string {
  const [a, b, c] = randomBytes(3);
  return `10.${a}.${b}.${(c! % 250) + 1}`;
}

let counter = 0;
/** A fresh email per call. */
export function uniqueEmail(label: string): string {
  counter += 1;
  return `${label}-${Date.now()}-${counter}@e2e.test`;
}

/**
 * Signs the page's browser context in through the API (cookies land in the context), with
 * the TOTP code when 2FA is on. Faster than the form, which sign-in.spec.ts covers.
 */
export async function signInPage(page: Page, email: string, password: string, secret?: string) {
  const headers = { origin: BASE_URL, 'x-forwarded-for': clientIp() };
  const api = page.context().request;
  const res = await api.post('/api/auth/sign-in/email', { data: { email, password }, headers });
  expect(res.ok(), await res.text()).toBe(true);
  if ((await res.json()).twoFactorRedirect) {
    if (!secret) throw new Error(`${email} needs a second factor`);
    const verified = await api.post('/api/auth/two-factor/verify-totp', {
      data: { code: totp(secret) },
      headers,
    });
    expect(verified.ok(), await verified.text()).toBe(true);
  }
}

const MAILPIT = process.env['MAILPIT_URL']?.trim() || 'http://127.0.0.1:8025';

/** Subjects of the emails Mailpit holds for one address, newest first. */
export async function mailSubjects(to: string): Promise<string[]> {
  const ctx = await request.newContext();
  try {
    const res = await ctx.get(`${MAILPIT}/api/v1/search`, { params: { query: `to:"${to}"` } });
    expect(res.ok(), await res.text()).toBe(true);
    const body = (await res.json()) as { messages: { Subject: string }[] };
    return body.messages.map((message) => message.Subject);
  } finally {
    await ctx.dispose();
  }
}

/** The plain text of the newest email to an address that matches; waits for it to arrive. */
export async function mailText(to: string, matching: RegExp): Promise<string> {
  const ctx = await request.newContext();
  try {
    let found = '';
    await expect(async () => {
      const res = await ctx.get(`${MAILPIT}/api/v1/search`, { params: { query: `to:"${to}"` } });
      const { messages } = (await res.json()) as { messages: { ID: string }[] };
      const texts = await Promise.all(
        messages.map(async ({ ID }) => {
          const message = await ctx.get(`${MAILPIT}/api/v1/message/${ID}`);
          return ((await message.json()) as { Text: string }).Text;
        }),
      );
      found = texts.find((body) => matching.test(body)) ?? '';
      expect(found).not.toBe('');
    }).toPass({ timeout: 30_000 });
    return found;
  } finally {
    await ctx.dispose();
  }
}
