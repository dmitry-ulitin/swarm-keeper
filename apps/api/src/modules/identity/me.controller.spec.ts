import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import type { Auth } from './create-auth.js';
import {
  addMember,
  clientIp,
  createFamily,
  createMember,
  createUser,
  givePassword,
  sessionFor,
  startAuthApp,
  uniqueEmail,
} from './testing.js';

describe('GET /me', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
  });

  afterAll(() => app.close());

  function me(authorization: string) {
    return request(app.getHttpServer())
      .get('/me')
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp());
  }

  it('describes a viewer: permissions to read, to name faces and over their own, no 2FA prompt', async () => {
    const { familyId } = await createFamily(db);
    const user = await createMember(db, familyId, 'viewer');
    const res = await me(await sessionFor(auth, db, user.id, familyId)).expect(200);
    expect(res.body).toEqual({
      user: {
        id: user.id,
        name: user.email,
        email: user.email,
        locale: 'en',
        uiSize: 'compact',
        twoFactorEnabled: null,
        hasPassword: false,
      },
      families: [{ id: familyId, name: 'Family', role: 'viewer', memberCount: 2 }],
      activeFamilyId: familyId,
      role: 'viewer',
      permissions: [
        ...['album:delete', 'album:read', 'album:update'],
        ...['asset:delete', 'asset:read', 'asset:update', 'face:name'],
      ],
      twoFactorRequired: false,
      newcomers: [],
      personId: expect.any(String),
    });
  });

  it('tells an owner with a password and no 2FA to set it up', async () => {
    const { familyId } = await createFamily(db);
    const owner = await createMember(db, familyId, 'owner');
    await givePassword(db, owner.id);
    const res = await me(await sessionFor(auth, db, owner.id, familyId)).expect(200);
    expect(res.body.role).toBe('owner');
    expect(res.body.permissions).toContain('organization:delete');
    expect(res.body.twoFactorRequired).toBe(true);
    expect(res.body.user.hasPassword).toBe(true);
  });

  it('does not prompt a member with a password', async () => {
    const { familyId } = await createFamily(db);
    const user = await createMember(db, familyId, 'member');
    await givePassword(db, user.id);
    const res = await me(await sessionFor(auth, db, user.id, familyId)).expect(200);
    expect(res.body.twoFactorRequired).toBe(false);
  });

  it('lists every family with its role and member count', async () => {
    const first = await createFamily(db);
    const second = await createFamily(db);
    const user = await createMember(db, first.familyId, 'member');
    await addMember(db, second.familyId, user.id, 'admin');
    await createMember(db, second.familyId, 'viewer');
    const res = await me(await sessionFor(auth, db, user.id, second.familyId)).expect(200);
    expect(res.body.families).toEqual(
      expect.arrayContaining([
        { id: first.familyId, name: 'Family', role: 'member', memberCount: 2 },
        { id: second.familyId, name: 'Family', role: 'admin', memberCount: 3 },
      ]),
    );
    expect(res.body.role).toBe('admin');
  });

  it('answers someone without a family with empty fields', async () => {
    const user = await createUser(db, uniqueEmail('alone'));
    const res = await me(await sessionFor(auth, db, user.id, null)).expect(200);
    expect(res.body).toMatchObject({
      families: [],
      activeFamilyId: null,
      role: null,
      permissions: [],
      twoFactorRequired: false,
    });
  });

  it('ignores an active family the user is not in', async () => {
    const other = await createFamily(db);
    const user = await createUser(db, uniqueEmail('outsider'));
    const res = await me(await sessionFor(auth, db, user.id, other.familyId)).expect(200);
    expect(res.body).toMatchObject({ activeFamilyId: null, role: null, permissions: [] });
  });
});

describe('PATCH /me/preferences', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
  });

  afterAll(() => app.close());

  const patch = (authorization: string, body: object) =>
    request(app.getHttpServer())
      .patch('/me/preferences')
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp())
      .send(body);

  async function member() {
    const { familyId } = await createFamily(db);
    const user = await createMember(db, familyId, 'member');
    return sessionFor(auth, db, user.id, familyId);
  }

  it('saves the language and size, and /me shows them', async () => {
    const authorization = await member();
    await patch(authorization, { locale: 'ru', uiSize: 'large' }).expect(200, {
      locale: 'ru',
      uiSize: 'large',
    });
    const me = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp())
      .expect(200);
    expect(me.body.user).toMatchObject({ locale: 'ru', uiSize: 'large' });
    await patch(authorization, { uiSize: 'compact' }).expect(200, {
      locale: 'ru',
      uiSize: 'compact',
    });
  });

  it('refuses an unknown language or size', async () => {
    const authorization = await member();
    await patch(authorization, { locale: 'de' }).expect(400, {
      code: 'INVALID_REQUEST',
      params: { field: 'locale' },
    });
    await patch(authorization, { uiSize: 'huge' }).expect(400, {
      code: 'INVALID_REQUEST',
      params: { field: 'uiSize' },
    });
  });

  it('works for a user in no family', async () => {
    const user = await createUser(db, uniqueEmail('lonely'));
    const authorization = await sessionFor(auth, db, user.id, null);
    await patch(authorization, { locale: 'ru' }).expect(200);
  });
});

describe('PATCH /me/profile', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
  });

  afterAll(() => app.close());

  const patch = (authorization: string, body: object) =>
    request(app.getHttpServer())
      .patch('/me/profile')
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp())
      .send(body);

  async function member() {
    const { familyId } = await createFamily(db);
    const user = await createMember(db, familyId, 'member');
    return sessionFor(auth, db, user.id, familyId);
  }

  it('saves a trimmed name, and /me returns it', async () => {
    const authorization = await member();
    await patch(authorization, { name: '  Мария ' }).expect(200, { name: 'Мария' });
    const me = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp())
      .expect(200);
    expect(me.body.user).toMatchObject({ name: 'Мария' });
    expect(me.body.user).not.toHaveProperty('birthday');
  });

  it.each([
    [{ name: '' }, 'name'],
    [{ name: '   ' }, 'name'],
    [{ name: 'x'.repeat(101) }, 'name'],
    // The birthday lives on the person's card.
    [{ birthday: '1980-12-31' }, 'body'],
    [{}, 'body'],
  ])('refuses %j', async (body, field) => {
    await patch(await member(), body).expect(400, { code: 'INVALID_REQUEST', params: { field } });
  });
});
