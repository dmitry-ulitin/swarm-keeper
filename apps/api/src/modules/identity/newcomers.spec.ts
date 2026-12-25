import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, createDatabase, databaseUrl } from '../../database/index.js';
import type { Auth } from './create-auth.js';
import { noteJoin } from './newcomers.js';
import {
  addMember,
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

describe('newcomers in a family of one', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
  });

  afterAll(() => app.close());

  const memberOf = (familyId: string, userId: string) =>
    db
      .selectFrom('member')
      .select(['id', 'aloneUntil', 'createdAt'])
      .where('organizationId', '=', familyId)
      .where('userId', '=', userId)
      .executeTakeFirstOrThrow();

  const userId = async (email: string) =>
    (await db.selectFrom('user').select('id').where('email', '=', email).executeTakeFirstOrThrow())
      .id;

  async function newcomers(familyId: string, id: string): Promise<string[]> {
    const res = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', await sessionFor(auth, db, id, familyId))
      .set('x-forwarded-for', clientIp())
      .expect(200);
    return res.body.newcomers;
  }

  const seen = async (familyId: string, id: string) =>
    request(app.getHttpServer())
      .post('/family/newcomers/seen')
      .set('Authorization', await sessionFor(auth, db, id, familyId))
      .set('x-forwarded-for', clientIp());

  /** A member who joined `ms` after now, noted unless told otherwise. */
  async function join(familyId: string, name: string, ms: number, note = true): Promise<string> {
    const user = await createUser(db, uniqueEmail(name));
    await db.updateTable('user').set({ name }).where('id', '=', user.id).execute();
    await db
      .insertInto('member')
      .values({
        organizationId: familyId,
        userId: user.id,
        role: 'member',
        createdAt: new Date(Date.now() + ms),
      })
      .execute();
    if (note) await noteJoin(db, familyId, user.id);
    return user.id;
  }

  const invite = (family: { familyId: string; ownerId: string }, email: string) =>
    createInvitation(db, { familyId: family.familyId, inviterId: family.ownerId, email });

  async function expectTold(
    family: { familyId: string; ownerId: string },
    joinedId: string,
    name: string,
  ) {
    const owner = await memberOf(family.familyId, family.ownerId);
    const joined = await memberOf(family.familyId, joinedId);
    expect(owner.aloneUntil).toEqual(joined.createdAt);
    expect(joined.aloneUntil).toBeNull();
    expect(await newcomers(family.familyId, family.ownerId)).toEqual([name]);
    expect(await newcomers(family.familyId, joinedId)).toEqual([]);
  }

  it('a password sign-up marks the one who was alone', async () => {
    const family = await createFamily(db);
    const email = uniqueEmail('anna');
    const invitation = await invite(family, email);
    await request(app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .set('x-forwarded-for', clientIp())
      .send({
        name: 'Anna',
        email,
        password: 'correct horse battery',
        inviteToken: invitation.id,
      })
      .expect(200);
    await expectTold(family, await userId(email), 'Anna');
  });

  it('a passkey sign-up marks the one who was alone', async () => {
    const family = await createFamily(db);
    const email = uniqueEmail('valya');
    const invitation = await invite(family, email);
    const { verified } = await registerWithPasskey(app, {
      invitation: invitation.id,
      name: 'Valya',
    });
    expect(verified?.status).toBe(200);
    await expectTold(family, await userId(email), 'Valya');
  });

  it('an existing account accepting an invitation marks the one who was alone', async () => {
    const family = await createFamily(db);
    const elsewhere = await createFamily(db);
    const user = await createMember(db, elsewhere.familyId, 'member');
    const invitation = await invite(family, user.email);
    await request(app.getHttpServer())
      .post('/api/auth/organization/accept-invitation')
      .set('Authorization', await sessionFor(auth, db, user.id, elsewhere.familyId))
      .set('x-forwarded-for', clientIp())
      .send({ invitationId: invitation.id })
      .expect(200);
    await expectTold(family, user.id, user.email);
    expect((await memberOf(elsewhere.familyId, elsewhere.ownerId)).aloneUntil).toBeNull();
  });

  it('the first member of an empty family marks nobody', async () => {
    const { familyId, ownerId } = await createFamily(db);
    await noteJoin(db, familyId, ownerId);
    expect((await memberOf(familyId, ownerId)).aloneUntil).toBeNull();
    expect(await newcomers(familyId, ownerId)).toEqual([]);
  });

  it('nobody is marked when there were two', async () => {
    const { familyId, ownerId } = await createFamily(db);
    const second = await join(familyId, 'Second', 1000, false);
    const third = await join(familyId, 'Third', 2000);
    for (const id of [ownerId, second, third]) {
      expect((await memberOf(familyId, id)).aloneUntil).toBeNull();
      expect(await newcomers(familyId, id)).toEqual([]);
    }
  });

  it.each([['in order'], ['in reverse']])('two joining at once are both named, %s', async (how) => {
    const { familyId, ownerId } = await createFamily(db);
    const ids = [
      await join(familyId, 'Boris', 1000, false),
      await join(familyId, 'Vera', 2000, false),
    ];
    const order = how === 'in order' ? ids : [...ids].reverse();
    await Promise.all(order.map((id) => noteJoin(db, familyId, id)));
    expect((await memberOf(familyId, ownerId)).aloneUntil).toEqual(
      (await memberOf(familyId, ids[0]!)).createdAt,
    );
    expect((await memberOf(familyId, ids[0]!)).aloneUntil).toBeNull();
    expect(await newcomers(familyId, ownerId)).toEqual(['Boris', 'Vera']);
  });

  it('one who joined and left is not named, and the next one is', async () => {
    const { familyId, ownerId } = await createFamily(db);
    const gone = await join(familyId, 'Gone', 1000);
    await db.deleteFrom('member').where('userId', '=', gone).execute();
    expect(await newcomers(familyId, ownerId)).toEqual([]);
    await join(familyId, 'Next', 2000);
    expect(await newcomers(familyId, ownerId)).toEqual(['Next']);
  });

  it('seen clears only the caller’s mark in the active family; twice is fine', async () => {
    const first = await createFamily(db);
    const second = await createFamily(db);
    await db
      .updateTable('member')
      .set({ userId: first.ownerId })
      .where('organizationId', '=', second.familyId)
      .execute();
    await join(first.familyId, 'One', 1000);
    await join(second.familyId, 'Two', 1000);
    expect((await seen(first.familyId, first.ownerId)).status).toBe(204);
    expect((await seen(first.familyId, first.ownerId)).status).toBe(204);
    expect(await newcomers(first.familyId, first.ownerId)).toEqual([]);
    expect(await newcomers(second.familyId, first.ownerId)).toEqual(['Two']);
  });

  it('a third member joining after it was seen brings nothing', async () => {
    const { familyId, ownerId } = await createFamily(db);
    await join(familyId, 'Second', 1000);
    expect((await seen(familyId, ownerId)).status).toBe(204);
    await join(familyId, 'Third', 2000);
    expect(await newcomers(familyId, ownerId)).toEqual([]);
  });

  it('somebody of no family cannot say it was seen', async () => {
    const { familyId } = await createFamily(db);
    const stranger = await createUser(db, uniqueEmail('stranger'));
    expect((await seen(familyId, stranger.id)).status).toBe(403);
  });

  it('a failure to mark does not reach whoever joins', async () => {
    const { familyId } = await createFamily(db);
    const user = await createUser(db, uniqueEmail('late'));
    await addMember(db, familyId, user.id, 'member');
    const broken = createDatabase(databaseUrl());
    await broken.destroy();
    await expect(noteJoin(broken, familyId, user.id)).resolves.toBeUndefined();
  });
});
