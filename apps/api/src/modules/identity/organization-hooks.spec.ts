import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import type { Auth } from './create-auth.js';
import {
  clientIp,
  createFamily,
  createInvitation,
  createMember,
  createUser,
  enableTwoFactor,
  givePassword,
  sessionFor,
  startAuthApp,
  uniqueEmail,
} from './testing.js';

describe('family admin routes (Better Auth organization)', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyId: string;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
    ({ familyId } = await createFamily(db));
  });

  afterAll(() => app.close());

  function post(path: string, authorization: string, body: object) {
    return request(app.getHttpServer())
      .post(`/api/auth/organization/${path}`)
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp())
      .send(body);
  }

  /** A family member with a password and 2FA on, as a session. */
  async function secured(role: string) {
    const user = await createMember(db, familyId, role);
    await givePassword(db, user.id);
    await enableTwoFactor(db, user.id);
    return sessionFor(auth, db, user.id, familyId);
  }

  async function memberId(role: string) {
    const user = await createMember(db, familyId, role);
    const row = await db
      .selectFrom('member')
      .select('id')
      .where('userId', '=', user.id)
      .executeTakeFirstOrThrow();
    return row.id;
  }

  // Better Auth stops at 100 rows unless told otherwise, and used invitations count too.
  it('lists a new invitation in a family that has sent more than a hundred', async () => {
    const family = await createFamily(db);
    await givePassword(db, family.ownerId);
    await enableTwoFactor(db, family.ownerId);
    const owner = await sessionFor(auth, db, family.ownerId, family.familyId);
    for (let i = 0; i < 100; i += 1) {
      await createInvitation(db, {
        familyId: family.familyId,
        inviterId: family.ownerId,
        email: uniqueEmail('joined'),
        status: 'accepted',
      });
    }
    const email = uniqueEmail('newest');
    await post('invite-member', owner, { email, role: 'member' }).expect(200);

    const res = await request(app.getHttpServer())
      .get('/api/auth/organization/list-invitations')
      .query({ organizationId: family.familyId })
      .set('Authorization', owner)
      .set('x-forwarded-for', clientIp())
      .expect(200);

    expect(res.body).toHaveLength(101);
    expect(res.body).toContainEqual(expect.objectContaining({ email, status: 'pending' }));
  });

  describe('creatorRole: only an owner grants the owner role', () => {
    it('lets an owner invite an owner', async () => {
      await post('invite-member', await secured('owner'), {
        email: uniqueEmail('co-owner'),
        role: 'owner',
      }).expect(200);
    });

    it('does not let an admin invite an owner', async () => {
      const res = await post('invite-member', await secured('admin'), {
        email: uniqueEmail('x'),
        role: 'owner',
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('member routes are ours (A6c)', () => {
    it("refuses Better Auth's update-member-role, remove-member, leave and update for everyone", async () => {
      const authorization = await secured('owner');
      const target = await memberId('member');
      for (const [path, body] of [
        ['update-member-role', { memberId: target, role: 'admin' }],
        ['remove-member', { memberIdOrEmail: target }],
        ['leave', { organizationId: familyId }],
        ['update', { organizationId: familyId, data: { name: 'Bypass' } }],
      ] as const) {
        const res = await post(path, authorization, body);
        expect(res.status, path).toBe(403);
        expect(res.body.code, path).toBe('FORBIDDEN');
      }
      const row = await db
        .selectFrom('member')
        .select('role')
        .where('id', '=', target)
        .executeTakeFirst();
      expect(row?.role).toBe('member');
    });
  });

  describe('one role per member', () => {
    it.each(['admin,member', 'admin, member', 'member,', ' member'])(
      'rejects %j on invite',
      async (role) => {
        const res = await post('invite-member', await secured('owner'), {
          email: uniqueEmail('list'),
          role,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('SINGLE_ROLE_REQUIRED');
      },
    );

    it('rejects a role array on invite', async () => {
      const res = await post('invite-member', await secured('owner'), {
        email: uniqueEmail('array'),
        role: ['admin', 'member'],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SINGLE_ROLE_REQUIRED');
    });
  });

  describe('2FA for owners and admins with a password', () => {
    async function ownerWithoutTwoFactor() {
      const user = await createMember(db, familyId, 'owner');
      await givePassword(db, user.id);
      return { user, authorization: await sessionFor(auth, db, user.id, familyId) };
    }

    it('blocks inviting members until 2FA is on', async () => {
      const { user, authorization } = await ownerWithoutTwoFactor();
      const invite = await post('invite-member', authorization, {
        email: uniqueEmail('n'),
        role: 'member',
      });
      expect(invite.status).toBe(403);
      expect(invite.body.code).toBe('TWO_FACTOR_REQUIRED');

      await enableTwoFactor(db, user.id);
      await post('invite-member', await sessionFor(auth, db, user.id, familyId), {
        email: uniqueEmail('n2'),
        role: 'member',
      }).expect(200);
    });

    it('blocks cancelling an invitation until 2FA is on', async () => {
      const { user, authorization } = await ownerWithoutTwoFactor();
      const invitation = await createInvitation(db, {
        familyId,
        inviterId: user.id,
        email: uniqueEmail('c'),
      });
      const res = await post('cancel-invitation', authorization, { invitationId: invitation.id });
      expect(res.body.code).toBe('TWO_FACTOR_REQUIRED');
    });

    // Regression: the hook must not depend on guessing the family the way Better Auth does.
    it.each([
      ['an empty organizationId', { organizationId: '' }],
      ['another family’s id', { organizationId: '00000000-0000-7000-8000-000000000001' }],
      ['a malformed organizationId', { organizationId: 'nope' }],
    ])('cannot be bypassed with %s', async (_name, extra) => {
      const { authorization } = await ownerWithoutTwoFactor();
      const invite = await post('invite-member', authorization, {
        email: uniqueEmail('bypass'),
        role: 'member',
        ...extra,
      });
      expect(invite.body.code).toBe('TWO_FACTOR_REQUIRED');
      // Better Auth's update is closed outright: renaming goes through PATCH /api/v1/family.
      const rename = await post('update', authorization, { data: { name: 'Pwned' }, ...extra });
      expect(rename.body.code).toBe('FORBIDDEN');
    });

    it('cannot cancel an invitation by pointing organizationId elsewhere', async () => {
      const { user, authorization } = await ownerWithoutTwoFactor();
      const invitation = await createInvitation(db, {
        familyId,
        inviterId: user.id,
        email: uniqueEmail('cx'),
      });
      const res = await post('cancel-invitation', authorization, {
        invitationId: invitation.id,
        organizationId: '00000000-0000-7000-8000-000000000001',
      });
      expect(res.body.code).toBe('TWO_FACTOR_REQUIRED');
      const row = await db
        .selectFrom('invitation')
        .select('status')
        .where('id', '=', invitation.id)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe('pending');
    });

    it('answers a member with Better Auth’s refusal, not a 2FA prompt', async () => {
      const user = await createMember(db, familyId, 'member');
      await givePassword(db, user.id);
      const res = await post('invite-member', await sessionFor(auth, db, user.id, familyId), {
        email: uniqueEmail('m'),
        role: 'viewer',
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body.code).not.toBe('TWO_FACTOR_REQUIRED');
    });
  });

  describe('active family at sign-in', () => {
    async function signInWithPassword(email: string, password: string) {
      const res = await request(app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .set('x-forwarded-for', clientIp())
        .send({ email, password })
        .expect(200);
      const session = await request(app.getHttpServer())
        .get('/api/auth/get-session')
        .set('Authorization', `Bearer ${res.body.token}`)
        .set('x-forwarded-for', clientIp())
        .expect(200);
      return session.body.session.activeOrganizationId as string | null;
    }

    async function userWithPassword(password: string) {
      const user = await createUser(db, uniqueEmail('signin'));
      const ctx = await auth.$context;
      await db
        .insertInto('account')
        .values({
          userId: user.id,
          accountId: user.id,
          providerId: 'credential',
          password: await ctx.password.hash(password),
          updatedAt: new Date(),
        })
        .execute();
      return user;
    }

    it('makes the first family active', async () => {
      const user = await userWithPassword('a long test password');
      const later = await createFamily(db);
      await db
        .insertInto('member')
        .values({
          organizationId: familyId,
          userId: user.id,
          role: 'member',
          createdAt: new Date(Date.now() - 60_000),
        })
        .execute();
      await db
        .insertInto('member')
        .values({
          organizationId: later.familyId,
          userId: user.id,
          role: 'member',
          createdAt: new Date(),
        })
        .execute();
      expect(await signInWithPassword(user.email, 'a long test password')).toBe(familyId);
    });

    it('leaves it empty for someone without a family', async () => {
      const user = await userWithPassword('a long test password');
      expect(await signInWithPassword(user.email, 'a long test password')).toBeNull();
    });
  });
});
