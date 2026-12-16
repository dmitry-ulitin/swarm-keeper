import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, peopleKit } from './people.testing.js';
import { startArchiveApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const timelineIds = async (who: Person) =>
  ((await who.get('/timeline').expect(200)).body.items as { id: string }[]).map((i) => i.id);

const row = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .select(['visibility', 'updatedAt'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );

const audit = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params'])
        .where('targetId', '=', id)
        .where('action', '=', 'asset.visibility')
        .orderBy('at')
        .execute(),
    );

const sorted = (ids: string[]) => [...ids].sort();

describe('POST /assets/visibility', () => {
  it('the owner shares and hides own assets, with audit', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const other = await fam.person();
    const a = await seed(member, { visibility: 'private' });
    const b = await seed(member, { visibility: 'private' });
    const before = (await row(member, a.id)).updatedAt;
    expect(await timelineIds(other)).toEqual([]);

    const shared = await member
      .post('/assets/visibility', { ids: [a.id, b.id], visibility: 'family' })
      .expect(200);
    expect(sorted(shared.body.changed)).toEqual(sorted([a.id, b.id]));
    expect(sorted(await timelineIds(other))).toEqual(sorted([a.id, b.id]));
    expect(await audit(member, a.id)).toEqual([
      { actorId: member.ctx.userId, params: { from: 'private', to: 'family' } },
    ]);
    expect(new Date((await row(member, a.id)).updatedAt).getTime()).toBeGreaterThan(
      new Date(before).getTime(),
    );

    await member
      .post('/assets/visibility', { ids: [a.id, b.id], visibility: 'private' })
      .expect(200);
    expect(await timelineIds(other)).toEqual([]);
  });

  it('reports only changed ids', async () => {
    const member = await newFamily().person();
    const secret = await seed(member, { visibility: 'private' });
    const shared = await seed(member);
    const res = await member
      .post('/assets/visibility', { ids: [secret.id, shared.id], visibility: 'family' })
      .expect(200);
    expect(res.body).toEqual({ changed: [secret.id] });
    expect(await audit(member, shared.id)).toEqual([]);
  });

  it("refuses another member's family asset, changing nothing", async () => {
    const fam = newFamily();
    const member = await fam.person();
    const admin = await fam.person('admin');
    const other = await fam.person();
    const own = await seed(member, { visibility: 'private' });
    const theirs = await seed(other);
    const res = await member
      .post('/assets/visibility', { ids: [own.id, theirs.id], visibility: 'family' })
      .expect(403);
    expect(res.body).toEqual({ code: 'FORBIDDEN', params: { id: theirs.id } });
    expect((await row(member, own.id)).visibility).toBe('private');

    const byAdmin = await admin
      .post('/assets/visibility', { ids: [theirs.id], visibility: 'private' })
      .expect(403);
    expect(byAdmin.body).toEqual({ code: 'FORBIDDEN', params: { id: theirs.id } });
    expect((await row(other, theirs.id)).visibility).toBe('family');
  });

  it("another member's private asset looks like a missing one", async () => {
    const fam = newFamily();
    const owner = await fam.person('owner');
    const member = await fam.person();
    const secret = await seed(member, { visibility: 'private' });
    const unknown = randomUUID();
    for (const id of [secret.id, unknown]) {
      const res = await owner
        .post('/assets/visibility', { ids: [id], visibility: 'family' })
        .expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id } });
    }
    expect((await row(member, secret.id)).visibility).toBe('private');
  });

  it('refuses deleted assets', async () => {
    const member = await newFamily().person();
    const gone = await seed(member, { visibility: 'private', deleted: true });
    const live = await seed(member, { visibility: 'private' });
    const res = await member
      .post('/assets/visibility', { ids: [live.id, gone.id], visibility: 'family' })
      .expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id: gone.id } });
    expect((await row(member, live.id)).visibility).toBe('private');
  });

  it('validates the input', async () => {
    const member = await newFamily().person();
    const x = await seed(member);
    for (const visibility of [undefined, 'everyone', 1]) {
      const res = await member.post('/assets/visibility', { ids: [x.id], visibility }).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'visibility' } });
    }
    const many = Array.from({ length: 501 }, () => randomUUID());
    for (const ids of [[], many]) {
      const res = await member
        .post('/assets/visibility', { ids, visibility: 'family' })
        .expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'ids' } });
    }
  });

  it('a viewer may not', async () => {
    const fam = newFamily();
    const member = await fam.person();
    const viewer = await fam.person('viewer');
    const x = await seed(member);
    await viewer.post('/assets/visibility', { ids: [x.id], visibility: 'private' }).expect(403);
    expect((await row(member, x.id)).visibility).toBe('family');
  });
});
