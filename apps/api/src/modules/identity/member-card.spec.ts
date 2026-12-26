import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb, SYSTEM_ACTOR, createDatabase } from '../../database/index.js';
import type { Auth } from './create-auth.js';
import { ensureCard } from './member-card.js';
import {
  clientIp,
  createFamily,
  createInvitation,
  createMember,
  createUser,
  sessionFor,
  startAuthApp,
  uniqueEmail,
} from './testing.js';
import { registerWithPasskey } from './testing-webauthn.js';

type Family = { familyId: string; ownerId: string };

let app: INestApplication;
let db: Database;
let auth: Auth;

beforeAll(async () => {
  ({ app, db, auth } = await startAuthApp());
});
afterAll(() => app.close());

const inFamily = <T>(
  familyId: string,
  fn: Parameters<typeof FamilyDb.prototype.run<T>>[1],
): Promise<T> => new FamilyDb(db).run({ familyId, userId: SYSTEM_ACTOR }, fn);

const cards = (familyId: string) =>
  inFamily(familyId, (trx) =>
    trx.selectFrom('person').select(['id', 'name', 'userId']).orderBy('id').execute(),
  );
const addCard = async (familyId: string, name: string, userId: string | null = null) =>
  (
    await inFamily(familyId, (trx) =>
      trx
        .insertInto('person')
        .values({ familyId, name, userId })
        .returning('id')
        .executeTakeFirstOrThrow(),
    )
  ).id;
const events = (familyId: string, id: string) =>
  inFamily(familyId, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['actorId', 'action', 'params'])
      .where('targetId', '=', id)
      .orderBy('id')
      .execute(),
  );
const userId = async (email: string) =>
  (await db.selectFrom('user').select('id').where('email', '=', email).executeTakeFirstOrThrow())
    .id;
const as = async (id: string, familyId: string) => {
  const authorization = await sessionFor(auth, db, id, familyId);
  return (method: 'get' | 'post', path: string, body?: object) => {
    const server = request(app.getHttpServer());
    const req = (method === 'get' ? server.get(path) : server.post(path))
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp());
    return body ? req.send(body) : req;
  };
};
const me = async (id: string, familyId: string) =>
  (await (await as(id, familyId))('get', '/me').expect(200)).body as { personId: string | null };

const invite = (family: Family, email: string, personId?: string) =>
  createInvitation(db, {
    familyId: family.familyId,
    inviterId: family.ownerId,
    email,
    ...(personId && { personId }),
  });

async function accept(family: Family, id: string, invitationId: string): Promise<void> {
  const call = await as(id, family.familyId);
  await call('post', '/api/auth/organization/accept-invitation', { invitationId }).expect(200);
}

/** Every way to join, by an invitation that may name a card; answers the account's id. */
const WAYS = {
  'a password': async (family: Family, name: string, personId?: string) => {
    const email = uniqueEmail('password');
    const { id } = await invite(family, email, personId);
    await request(app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .set('x-forwarded-for', clientIp())
      .send({ name, email, password: 'correct horse battery', inviteToken: id })
      .expect(200);
    return userId(email);
  },
  'a passkey': async (family: Family, name: string, personId?: string) => {
    const email = uniqueEmail('passkey');
    const { id } = await invite(family, email, personId);
    const { verified } = await registerWithPasskey(app, { invitation: id, name });
    expect(verified?.status).toBe(200);
    return userId(email);
  },
  'an existing account': async (family: Family, name: string, personId?: string) => {
    const user = await createUser(db, uniqueEmail('existing'));
    await db.updateTable('user').set({ name }).where('id', '=', user.id).execute();
    const { id } = await invite(family, user.email, personId);
    await accept(family, user.id, id);
    return user.id;
  },
};
const join = WAYS['an existing account'];

describe('every member has a card', () => {
  describe.each(Object.entries(WAYS))('joining with %s', (_way, joinBy) => {
    it('links the card chosen in the invitation', async () => {
      const family = await createFamily(db);
      const grandma = await addCard(family.familyId, 'Бабушка Валя');
      const id = await joinBy(family, 'Валентина', grandma);
      expect(await cards(family.familyId)).toEqual([
        { id: grandma, name: 'Бабушка Валя', userId: id },
      ]);
      expect(await events(family.familyId, grandma)).toEqual([
        { actorId: id, action: 'person.account', params: { from: null, to: id } },
      ]);
    });

    it('makes one with the account’s name when none was chosen', async () => {
      const family = await createFamily(db);
      const id = await joinBy(family, 'Валентина');
      const [card, ...others] = await cards(family.familyId);
      expect(card).toMatchObject({ name: 'Валентина', userId: id });
      expect(others).toEqual([]);
      expect(await events(family.familyId, card!.id)).toEqual([
        { actorId: id, action: 'person.create', params: {} },
      ]);
    });
  });

  it('a taken name gets a number, and its card is not linked', async () => {
    const family = await createFamily(db);
    const first = await addCard(family.familyId, 'Валентина');
    const a = await join(family, 'валентина');
    const b = await join(family, 'Валентина');
    const all = await cards(family.familyId);
    expect(all.find((c) => c.id === first)?.userId).toBeNull();
    expect(all.find((c) => c.userId === a)?.name).toBe('валентина (2)');
    expect(all.find((c) => c.userId === b)?.name).toBe('Валентина (3)');
  });

  it('a chosen card deleted before joining: a new one', async () => {
    const family = await createFamily(db);
    const card = await addCard(family.familyId, 'Валя');
    const user = await createUser(db, uniqueEmail('late'));
    const { id } = await invite(family, user.email, card);
    await inFamily(family.familyId, (trx) =>
      trx.deleteFrom('person').where('id', '=', card).execute(),
    );
    await accept(family, user.id, id);
    expect(await cards(family.familyId)).toEqual([
      { id: expect.any(String), name: user.email, userId: user.id },
    ]);
  });

  it('two invitations for one card: the first to join gets it, the second a new one', async () => {
    const family = await createFamily(db);
    const card = await addCard(family.familyId, 'Валя');
    const [a, b] = [await createUser(db, uniqueEmail('a')), await createUser(db, uniqueEmail('b'))];
    const [forA, forB] = [await invite(family, a.email, card), await invite(family, b.email, card)];
    await accept(family, a.id, forA.id);
    await accept(family, b.id, forB.id);
    const all = await cards(family.familyId);
    expect(all).toHaveLength(2);
    expect(all.find((c) => c.id === card)?.userId).toBe(a.id);
    expect(all.find((c) => c.id !== card)).toMatchObject({ name: b.email, userId: b.id });
  });

  it('a card that could not be made keeps nobody out and is made when they open the app', async () => {
    const family = await createFamily(db);
    const member = await createMember(db, family.familyId, 'viewer');
    // Nothing listens there: every query fails.
    const broken = createDatabase('postgres://nobody@127.0.0.1:1/nowhere');
    await expect(ensureCard(broken, family.familyId, member.id)).resolves.toBeNull();
    await broken.destroy();
    expect(await cards(family.familyId)).toEqual([]);

    const { personId } = await me(member.id, family.familyId);
    expect(await cards(family.familyId)).toEqual([
      { id: personId, name: member.email, userId: member.id },
    ]);
  });

  it('two devices opening the app at once make one card', async () => {
    const family = await createFamily(db);
    const member = await createMember(db, family.familyId, 'member');
    const call = await as(member.id, family.familyId);
    const answers = await Promise.all(Array.from({ length: 5 }, () => call('get', '/me')));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const [card, ...others] = await cards(family.familyId);
    expect(others).toEqual([]);
    expect(answers.map((r) => r.body.personId)).toEqual(Array(5).fill(card!.id));
  });

  it('someone who is not in the family gets no card', async () => {
    const family = await createFamily(db);
    const stranger = await createUser(db, uniqueEmail('stranger'));
    expect(await ensureCard(db, family.familyId, stranger.id)).toBeNull();
    expect(await cards(family.familyId)).toEqual([]);
  });

  it('who comes back has the card they had, whatever the new invitation names', async () => {
    const family = await createFamily(db);
    const id = await join(family, 'Валя');
    const [own] = await cards(family.familyId);
    await (await as(id, family.familyId))('post', '/family/leave').expect(200);
    const other = await addCard(family.familyId, 'Другая');
    const { email } = await db
      .selectFrom('user')
      .select('email')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await accept(family, id, (await invite(family, email, other)).id);
    expect((await me(id, family.familyId)).personId).toBe(own!.id);
    expect((await cards(family.familyId)).find((c) => c.id === other)?.userId).toBeNull();
  });

  it('a former member’s card may be given to somebody else; then the invitation decides', async () => {
    const family = await createFamily(db);
    const old = await join(family, 'Валя');
    const [own] = await cards(family.familyId);
    await (await as(old, family.familyId))('post', '/family/leave').expect(200);
    const heir = await join(family, 'Галя', own!.id);
    expect((await me(heir, family.familyId)).personId).toBe(own!.id);

    const other = await addCard(family.familyId, 'Другая');
    const { email } = await db
      .selectFrom('user')
      .select('email')
      .where('id', '=', old)
      .executeTakeFirstOrThrow();
    await accept(family, old, (await invite(family, email, other)).id);
    expect((await me(old, family.familyId)).personId).toBe(other);
    expect(await cards(family.familyId)).toHaveLength(2);
  });

  it('in two families there are two cards', async () => {
    const [one, two] = [await createFamily(db), await createFamily(db)];
    const user = await createMember(db, one.familyId, 'member');
    await accept(two, user.id, (await invite(two, user.email)).id);
    const first = (await me(user.id, one.familyId)).personId;
    const second = (await me(user.id, two.familyId)).personId;
    expect(first).not.toBe(second);
    expect(await cards(one.familyId)).toHaveLength(1);
    expect(await cards(two.familyId)).toHaveLength(1);
  });

  it('the members list names each member’s card', async () => {
    const family = await createFamily(db);
    const id = await join(family, 'Валя');
    const list = (await (await as(id, family.familyId))('get', '/family/members').expect(200))
      .body as { userId: string; personId: string | null }[];
    const card = (await cards(family.familyId)).find((c) => c.userId === id)!;
    expect(list.map(({ userId: u, personId }) => [u, personId])).toEqual([
      [family.ownerId, null],
      [id, card.id],
    ]);
  });
});

describe('inviting for a card', () => {
  const send = async (family: Family, personId: unknown) =>
    (await as(family.ownerId, family.familyId))('post', '/api/auth/organization/invite-member', {
      email: uniqueEmail('invited'),
      role: 'member',
      organizationId: family.familyId,
      personId,
    });

  it('keeps the card, and the invitation page does not show it', async () => {
    const family = await createFamily(db);
    const card = await addCard(family.familyId, 'Валя');
    const res = await send(family, card);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = await db
      .selectFrom('invitation')
      .select('personId')
      .where('id', '=', res.body.id)
      .executeTakeFirstOrThrow();
    expect(row.personId).toBe(card);
    const page = await request(app.getHttpServer())
      .get(`/invitations/${res.body.id}`)
      .set('x-forwarded-for', clientIp())
      .expect(200);
    expect(JSON.stringify(page.body)).not.toContain(card);
  });

  it('is refused for another family’s card, a member’s card and anything else', async () => {
    const family = await createFamily(db);
    const foreign = await addCard((await createFamily(db)).familyId, 'Чужая');
    const taken = await addCard(family.familyId, 'Владелец', family.ownerId);
    for (const personId of [foreign, taken, 'not-a-uuid', '']) {
      const res = await send(family, personId);
      expect(res.status, String(personId)).toBe(400);
      expect(res.body.code).toBe('PERSON_NOT_FREE');
    }
    const rows = await db
      .selectFrom('invitation')
      .select('id')
      .where('organizationId', '=', family.familyId)
      .execute();
    expect(rows).toEqual([]);
  });
});
