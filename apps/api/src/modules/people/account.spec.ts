import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { enableTwoFactor, givePassword } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, documentKit, startDocumentsApp } from '../documents/testing.js';
import type { PersonCard } from './people.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, person } = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

/** The caller's own card, made if they have none yet. */
const own = async (who: Person) => (await who.get('/me').expect(200)).body.personId as string;
const card = async (who: Person, id: string) =>
  (await who.get(`/people/${id}`).expect(200)).body as PersonCard;
const set = (who: Person, id: string, userId: unknown) =>
  who.put(`/people/${id}/account`, { userId });
const events = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params'])
        .where('targetId', '=', id)
        .where('action', '=', 'person.account')
        .orderBy('id')
        .execute(),
    );

async function setUp() {
  const f = newFamily();
  const admin = await f.person('admin');
  const a = await f.person();
  const b = await f.person('viewer');
  return { f, admin, a, b, cardA: await own(a), cardB: await own(b) };
}

describe('correcting whose card it is', () => {
  it('a free card takes the account; the member’s former card is left free', async () => {
    const { admin, a, cardA } = await setUp();
    const grandma = await person(admin, 'Бабушка Валя');
    const before = await card(admin, grandma.id);
    const res = await set(admin, grandma.id, a.ctx.userId).expect(200);
    expect(res.body).toEqual({
      ...before,
      userId: a.ctx.userId,
      account: { userId: a.ctx.userId, name: a.name, role: 'member' },
      version: res.body.version,
    });
    expect(res.body.version).not.toBe(before.version);
    expect(await own(a)).toBe(grandma.id);
    expect((await card(admin, cardA)).account).toBeNull();
    expect(await events(admin, grandma.id)).toEqual([
      { actorId: admin.ctx.userId, params: { from: null, to: a.ctx.userId } },
    ]);
    expect(await events(admin, cardA)).toEqual([
      { actorId: admin.ctx.userId, params: { from: a.ctx.userId, to: null } },
    ]);
    await admin.del(`/people/${cardA}`).expect(204);
  });

  it('two members exchange cards', async () => {
    const { admin, a, b, cardA, cardB } = await setUp();
    await set(admin, cardB, a.ctx.userId).expect(200);
    expect(await own(a)).toBe(cardB);
    expect(await own(b)).toBe(cardA);
    expect(await events(admin, cardA)).toEqual([
      { actorId: admin.ctx.userId, params: { from: a.ctx.userId, to: b.ctx.userId } },
    ]);
  });

  it('the holder of a taken card gets a new one when the other had none', async () => {
    const { f, admin, b, cardB } = await setUp();
    const late = await f.person();
    await set(admin, cardB, late.ctx.userId).expect(200);
    expect(await own(late)).toBe(cardB);
    expect(await own(b)).not.toBe(cardB);
  });

  it('a former member’s card is taken like a free one', async () => {
    const { admin, a, b, cardA, cardB } = await setUp();
    await b.post('/family/leave').expect(200);
    await set(admin, cardB, a.ctx.userId).expect(200);
    expect(await own(a)).toBe(cardB);
    expect((await card(admin, cardA)).account).toBeNull();
  });

  it('the same account again changes nothing', async () => {
    const { admin, a, cardA } = await setUp();
    const before = await card(admin, cardA);
    expect((await set(admin, cardA, a.ctx.userId).expect(200)).body).toEqual(before);
    expect(await events(admin, cardA)).toEqual([]);
  });

  it('two opposite exchanges at once leave everyone one card', async () => {
    const { admin, a, b, cardA, cardB } = await setUp();
    const answers = await Promise.all([
      set(admin, cardB, a.ctx.userId).then((r) => r.status),
      set(admin, cardA, b.ctx.userId).then((r) => r.status),
    ]);
    expect(answers).toEqual([200, 200]);
    expect([await own(a), await own(b)].sort()).toEqual([cardA, cardB].sort());
  });

  it('is for owners and admins, with 2FA if they have a password', async () => {
    const { admin, a, b, cardB } = await setUp();
    await set(a, cardB, a.ctx.userId).expect(403);
    await set(b, cardB, a.ctx.userId).expect(403);
    await givePassword(db, admin.ctx.userId);
    expect((await set(admin, cardB, a.ctx.userId).expect(403)).body.code).toBe(
      'TWO_FACTOR_REQUIRED',
    );
    await enableTwoFactor(db, admin.ctx.userId);
    await set(admin, cardB, a.ctx.userId).expect(200);
  });

  it('refuses who is not a member, and a card of another family', async () => {
    const { admin, b, cardA } = await setUp();
    await b.post('/family/leave').expect(200);
    for (const id of [b.ctx.userId, randomUUID()]) {
      const res = await set(admin, cardA, id).expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id } });
    }
    for (const id of ['x', null, undefined, 1]) {
      const res = await set(admin, cardA, id).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'userId' } });
    }
    const stranger = await newFamily().person('admin');
    const res = await set(stranger, cardA, stranger.ctx.userId).expect(404);
    expect(res.body).toEqual({ code: 'PERSON_NOT_FOUND', params: { id: cardA } });
  });
});
