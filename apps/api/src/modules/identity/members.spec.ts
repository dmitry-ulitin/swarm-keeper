import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of the assets module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startArchiveApp } from '../assets/testing.js';
import type { Auth } from './create-auth.js';
import { MembersService } from './members.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily } = peopleKit(() => ({ app, db, auth }));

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
