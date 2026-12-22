import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of the assets module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startArchiveApp } from '../assets/testing.js';
import type { Auth } from './create-auth.js';
import { MAILER, type Mailer } from './mailer.js';
import { addMember, clientIp, createInvitation, givePassword } from './testing.js';
import request from 'supertest';
import { latestMailTo } from '../mail/index.js';
import { MembersService } from './members.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const memberRow = (who: Person) =>
  db
    .selectFrom('member')
    .select(['id', 'role'])
    .where('organizationId', '=', who.ctx.familyId)
    .where('userId', '=', who.ctx.userId)
    .executeTakeFirst();

const hiddenAlbums = async (who: Person) =>
  (
    await app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx.selectFrom('album').select('id').where('hiddenWithMemberAt', 'is not', null).execute(),
      )
  ).map((a) => a.id);
const memberId = async (who: Person) => (await memberRow(who))!.id;

const events = (who: Person, action: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'targetId', 'params'])
        .where('familyId', '=', who.ctx.familyId)
        .where('action', '=', action)
        .execute(),
    );

const setRole = (actor: Person, target: string, role: unknown) =>
  actor.post(`/family/members/${target}/role`, { role });

describe('change role', () => {
  it('an owner makes a member admin and the audit says from/to', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const id = await memberId(member);
    const res = await setRole(owner, id, 'admin').expect(200);
    expect(res.body).toEqual({ id, role: 'admin' });
    expect((await memberRow(member))?.role).toBe('admin');
    expect(await events(owner, 'member.role')).toEqual([
      {
        actorId: owner.ctx.userId,
        targetId: member.ctx.userId,
        params: { from: 'member', to: 'admin' },
      },
    ]);
  });

  it('an unchanged role answers without an audit event', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const id = await memberId(member);
    await setRole(owner, id, 'member').expect(200, { id, role: 'member' });
    expect(await events(owner, 'member.role')).toEqual([]);
  });

  it('an admin cannot touch an owner', async () => {
    const fam = newFamily();
    const admin = await fam.person('admin');
    const owner = await fam.person('owner');
    const res = await setRole(admin, await memberId(owner), 'member').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('an admin cannot grant owner', async () => {
    const fam = newFamily();
    const admin = await fam.person('admin');
    const member = await fam.person();
    const res = await setRole(admin, await memberId(member), 'owner').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('nobody changes their own role', async () => {
    const owner = await newFamily().person('owner');
    const res = await setRole(owner, await memberId(owner), 'admin').expect(403);
    expect(res.body.code).toBe('CANNOT_MANAGE_SELF');
  });

  it('a list or unknown role is refused', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const id = await memberId(await fam.person());
    expect((await setRole(owner, id, ['admin']).expect(400)).body.code).toBe(
      'SINGLE_ROLE_REQUIRED',
    );
    expect((await setRole(owner, id, 'boss').expect(400)).body.code).toBe('SINGLE_ROLE_REQUIRED');
  });

  it('a member of another family is not found', async () => {
    const owner = await newFamily().person('owner');
    const stranger = await newFamily().person();
    const id = await memberId(stranger);
    const res = await setRole(owner, id, 'admin').expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id } });
  });

  it('a plain member is refused', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    await setRole(member, await memberId(other), 'viewer').expect(403);
  });

  it('two owners demoting each other at once: one of them gets LAST_OWNER', async () => {
    const fam = newFamily();
    const a = await fam.person('owner');
    const b = await fam.person('owner');
    // The family was created with an owner of its own: leave exactly these two.
    await db
      .updateTable('member')
      .set({ role: 'member' })
      .where('organizationId', '=', a.ctx.familyId)
      .where('userId', 'not in', [a.ctx.userId, b.ctx.userId])
      .execute();
    const members = app.get(MembersService);
    const results = await Promise.allSettled([
      members.setRole(a.ctx, await memberId(b), 'admin'),
      members.setRole(b.ctx, await memberId(a), 'admin'),
    ]);
    const failed = results.filter((r) => r.status === 'rejected');
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason.getResponse()).toEqual({
      code: 'LAST_OWNER',
      params: {},
    });
  });
});

const asset = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .select(['deletedAt', 'trashedWithMember'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );

const DAY_MS = 24 * 60 * 60 * 1000;

describe('remove a member', () => {
  it('an owner removes a member: access ends, private files go to the hidden trash, family files stay', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const mine = await seed(member, { visibility: 'private' });
    const shared = await seed(member, { visibility: 'family' });
    const albumOf = (visibility: 'private' | 'family') =>
      app.get(FamilyDb).run(member.ctx, (trx) =>
        trx
          .insertInto('album')
          .values({
            familyId: member.ctx.familyId,
            authorId: member.ctx.userId,
            title: 'A',
            visibility,
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const privateAlbum = await albumOf('private');
    await albumOf('family');
    const res = await owner.del(`/family/members/${await memberId(member)}`).expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['filesDeleteAt', 'removed']);
    expect(res.body.removed).toBe(true);
    const days = (new Date(res.body.filesDeleteAt).getTime() - Date.now()) / DAY_MS;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(await memberRow(member)).toBeUndefined();
    const sessions = await db
      .selectFrom('session')
      .select('activeOrganizationId')
      .where('userId', '=', member.ctx.userId)
      .execute();
    expect(sessions.every((s) => s.activeOrganizationId === null)).toBe(true);
    expect(await asset(owner, mine.id)).toMatchObject({ trashedWithMember: true });
    expect((await asset(owner, mine.id)).deletedAt).not.toBeNull();
    expect(await asset(owner, shared.id)).toEqual({ deletedAt: null, trashedWithMember: false });
    expect(await hiddenAlbums(owner)).toEqual([privateAlbum.id]);
    expect(await events(owner, 'member.remove')).toEqual([
      { actorId: owner.ctx.userId, targetId: member.ctx.userId, params: { role: 'member' } },
    ]);
    await member.get('/timeline').expect(403);
    const mail = await latestMailTo(member.name);
    expect(mail.text).toContain('removed');
    expect(mail.text).toContain(`http://localhost:4200/private-files/${member.ctx.familyId}`);
  });

  it('the email reads the same whether or not there were private files', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const [withFiles, without] = [await fam.person(), await fam.person()];
    await seed(withFiles, { visibility: 'private' });
    for (const who of [withFiles, without]) {
      await owner.del(`/family/members/${await memberId(who)}`).expect(200);
    }
    const [a, b] = [await latestMailTo(withFiles.name), await latestMailTo(without.name)];
    expect(a.text).toBe(b.text);
  });

  it("a removed member's sessions move to their other family", async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const other = await newFamily().person();
    await addMember(db, other.ctx.familyId, member.ctx.userId, 'member');
    await owner.del(`/family/members/${await memberId(member)}`).expect(200);
    const sessions = await db
      .selectFrom('session')
      .select('activeOrganizationId')
      .where('userId', '=', member.ctx.userId)
      .execute();
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((s) => s.activeOrganizationId === other.ctx.familyId)).toBe(true);
  });

  it('a failed email does not fail the removal', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const mailer = app.get<Mailer>(MAILER);
    const spy = vi.spyOn(mailer, 'memberRemoved').mockRejectedValueOnce(new Error('smtp down'));
    await owner.del(`/family/members/${await memberId(member)}`).expect(200);
    expect(spy).toHaveBeenCalledOnce();
    expect(await memberRow(member)).toBeUndefined();
  });

  it('nobody removes themselves here', async () => {
    const owner = await newFamily().person('owner');
    const res = await owner.del(`/family/members/${await memberId(owner)}`).expect(403);
    expect(res.body.code).toBe('CANNOT_MANAGE_SELF');
  });

  it('a member of another family is not found', async () => {
    const owner = await newFamily().person('owner');
    const id = await memberId(await newFamily().person());
    await owner.del(`/family/members/${id}`).expect(404, { code: 'NOT_FOUND', params: { id } });
  });

  it('an admin cannot remove an owner', async () => {
    const fam = newFamily();
    const admin = await fam.person('admin');
    const owner = await fam.person('owner');
    const res = await admin.del(`/family/members/${await memberId(owner)}`).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});

describe('2FA on our member routes', () => {
  it('an owner with a password and no 2FA is asked for it', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    await givePassword(db, owner.ctx.userId);
    const member = await fam.person();
    const res = await owner.del(`/family/members/${await memberId(member)}`).expect(403);
    expect(res.body.code).toBe('TWO_FACTOR_REQUIRED');
  });
});

describe('leave a family', () => {
  it('a member leaves: same hidden trash, member.leave, an email worded for leaving', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const mine = await seed(member, { visibility: 'private' });
    const res = await member.post('/family/leave').expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['filesDeleteAt', 'left']);
    expect(await memberRow(member)).toBeUndefined();
    expect(await asset(owner, mine.id)).toMatchObject({ trashedWithMember: true });
    expect(await events(owner, 'member.leave')).toEqual([
      { actorId: member.ctx.userId, targetId: member.ctx.userId, params: { role: 'member' } },
    ]);
    expect((await latestMailTo(member.name)).text).toContain('You left the family');
  });

  it('a viewer can leave', async () => {
    const fam = newFamily();
    await fam.person('owner');
    const viewer = await fam.person('viewer');
    await viewer.post('/family/leave').expect(200);
  });

  it('the last owner cannot leave, and the preview says so', async () => {
    const owner = await newFamily().person('owner');
    await db
      .updateTable('member')
      .set({ role: 'member' })
      .where('organizationId', '=', owner.ctx.familyId)
      .where('userId', '!=', owner.ctx.userId)
      .execute();
    expect((await owner.get('/family/leave-preview').expect(200)).body.lastOwner).toBe(true);
    const res = await owner.post('/family/leave').expect(409);
    expect(res.body).toEqual({ code: 'LAST_OWNER', params: {} });
  });

  it("the preview counts only the caller's own live private files", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    await seed(member, { visibility: 'private' });
    await seed(member, { visibility: 'private' });
    await seed(member, { visibility: 'family' });
    await seed(member, { visibility: 'private', deleted: true });
    await seed(other, { visibility: 'private' });
    const res = await member.get('/family/leave-preview').expect(200);
    expect(res.body.privateFiles).toBe(2);
    expect(res.body.lastOwner).toBe(false);
    expect(Object.keys(res.body).sort()).toEqual(['filesDeleteAt', 'lastOwner', 'privateFiles']);
  });
});

describe('coming back', () => {
  it('a removed member accepting a new invitation gets their private files back', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const mine = await seed(member, { visibility: 'private' });
    await owner.del(`/family/members/${await memberId(member)}`).expect(200);
    const invitation = await createInvitation(db, {
      familyId: owner.ctx.familyId,
      inviterId: owner.ctx.userId,
      email: member.name,
    });
    const session = await (await auth.$context).internalAdapter.createSession(member.ctx.userId);
    await request(app.getHttpServer())
      .post('/api/auth/organization/accept-invitation')
      .set('Authorization', `Bearer ${session.token}`)
      .set('x-forwarded-for', clientIp())
      .send({ invitationId: invitation.id })
      .expect(200);
    expect(await asset(owner, mine.id)).toEqual({ deletedAt: null, trashedWithMember: false });
  });
});

describe('family members and name', () => {
  it('every member lists the family with birthdays but no years', async () => {
    const fam = newFamily();
    const viewer = await fam.person('viewer');
    const member = await fam.person();
    await db
      .updateTable('user')
      .set({ birthday: '1980-12-31' } as never)
      .where('id', '=', member.ctx.userId)
      .execute();
    const res = await viewer.get('/family/members').expect(200);
    const row = (res.body as { userId: string; birthday: string | null }[]).find(
      (m) => m.userId === member.ctx.userId,
    );
    expect(row).toMatchObject({ role: 'member', birthday: '12-31' });
    expect(JSON.stringify(res.body)).not.toContain('1980');
  });

  const familyName = (who: Person) =>
    db
      .selectFrom('organization')
      .select('name')
      .where('id', '=', who.ctx.familyId)
      .executeTakeFirstOrThrow();

  it('an owner renames the family; the audit event names both names', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const before = (await familyName(owner)).name;
    const res = await owner.patch('/family', { name: '  Новое имя ' }).expect(200);
    expect(res.body).toEqual({ id: owner.ctx.familyId, name: 'Новое имя' });
    expect((await familyName(owner)).name).toBe('Новое имя');
    expect(await events(owner, 'family.rename')).toEqual([
      {
        actorId: owner.ctx.userId,
        targetId: owner.ctx.familyId,
        params: { from: before, to: 'Новое имя' },
      },
    ]);
  });

  it('an unchanged name writes no audit event', async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const name = (await familyName(owner)).name;
    await owner.patch('/family', { name }).expect(200);
    expect(await events(owner, 'family.rename')).toEqual([]);
  });

  it('a member may not rename the family', async () => {
    const member = await newFamily().person();
    await member.patch('/family', { name: 'Чужое' }).expect(403);
  });

  it.each(['', '   ', 'x'.repeat(101), 5])('a name of %j is refused', async (name) => {
    const owner = await newFamily().person('owner');
    await owner
      .patch('/family', { name })
      .expect(400, { code: 'INVALID_REQUEST', params: { field: 'name' } });
  });
});
