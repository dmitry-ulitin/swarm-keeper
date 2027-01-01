import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { faceKit } from '../faces/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, createUser, uniqueEmail } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { linkKit, startLinksApp } from '../links/testing.js';
import type { Person } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link, openLink, seedZip } = linkKit(() => ({ app, db, auth }));
const { seedFace } = faceKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
});
afterAll(() => app.close());

/** Everybody but `who` leaves the family; their files stay. */
const leaveAlone = (who: Person) =>
  db
    .deleteFrom('member')
    .where('organizationId', '=', who.ctx.familyId)
    .where('userId', '!=', who.ctx.userId)
    .execute();

const audits = (who: Person, action: string) =>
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

const visibility = async (who: Person) => {
  const rows = await app
    .get(FamilyDb)
    .run(who.ctx, async (trx) => [
      ...(await trx.selectFrom('asset').select(['id', 'visibility']).execute()),
      ...(await trx.selectFrom('album').select(['id', 'visibility']).execute()),
    ]);
  return new Map(rows.map((row) => [row.id, row.visibility]));
};

const NOTHING = {
  ...{ photos: 0, documents: 0, albums: 0, trash: 0, canHide: false },
  closedLinks: 0,
};

describe('what the family sees', () => {
  it('counts photos and videos, documents and albums the family sees', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const relative = await f.person('member');
    await seed(owner);
    await seed(owner, { kind: 'video' });
    await seed(relative);
    await seed(owner, { kind: 'document' });
    await album(owner);
    // In the trash, where a newcomer who manages the archive would find them.
    await seed(owner, { deleted: true });
    await seed(owner, { kind: 'document', deleted: true });
    // None of these count: private, a relative's in the trash, another family's.
    await seed(owner, { visibility: 'private' });
    await seed(owner, { kind: 'document', visibility: 'private' });
    await seed(owner, { visibility: 'private', deleted: true });
    await seed(relative, { deleted: true });
    await album(owner, { visibility: 'private' });
    const stranger = await newFamily().person('owner');
    await seed(stranger);
    await album(stranger);
    const res = await owner.get('/family/shown').expect(200);
    expect(res.body).toEqual({
      ...{ photos: 3, documents: 1, albums: 1, trash: 2, canHide: true },
      closedLinks: 0,
    });
  });

  it('has nothing to say of a private archive', async () => {
    const owner = await newFamily().person('owner');
    await seed(owner, { visibility: 'private' });
    expect((await owner.get('/family/shown').expect(200)).body).toEqual(NOTHING);
  });

  it('makes the caller’s own private and answers what is left', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const relative = await f.person('member');
    const own = [
      await seed(owner),
      await seed(owner, { kind: 'video' }),
      await seed(owner, { kind: 'document' }),
    ].map((asset) => asset.id);
    const theirs = (await seed(relative)).id;
    const ownAlbum = (await album(owner)).id;
    const shared = (await album(owner)).id;
    const theirAlbum = (await album(relative)).id;
    await link(owner, ownAlbum, own[0]!);
    await link(owner, shared, own[0]!);
    await link(relative, shared, theirs);
    await leaveAlone(owner);

    const res = await owner.post('/family/shown/hide').expect(200);
    expect(res.body).toEqual({
      ...{ photos: 1, documents: 0, albums: 2, trash: 0, canHide: false },
      closedLinks: 0,
    });
    const now = await visibility(owner);
    for (const id of [...own, ownAlbum]) expect(now.get(id)).toBe('private');
    for (const id of [theirs, shared, theirAlbum]) expect(now.get(id)).toBe('family');
    expect((await owner.get('/family/shown').expect(200)).body).toEqual(res.body);

    const params = { from: 'family', to: 'private' };
    const actorId = owner.ctx.userId;
    const events = await audits(owner, 'asset.visibility');
    expect(events).toHaveLength(own.length);
    expect(events).toEqual(
      expect.arrayContaining(own.map((targetId) => ({ actorId, targetId, params }))),
    );
    expect(await audits(owner, 'album.visibility')).toEqual([
      { actorId, targetId: ownAlbum, params },
    ]);
  });

  it('hides the caller’s own in the trash too, and leaves it there', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const relative = await f.person('member');
    const own = (await seed(owner, { deleted: true })).id;
    const hidden = (await seed(owner, { visibility: 'private', deleted: true })).id;
    const theirs = (await seed(relative, { deleted: true })).id;
    await leaveAlone(owner);
    const before = (await owner.get('/family/shown').expect(200)).body;
    expect(before).toEqual({ ...NOTHING, trash: 1, canHide: true });

    expect((await owner.post('/family/shown/hide').expect(200)).body).toEqual(NOTHING);
    const now = await visibility(owner);
    expect([own, hidden, theirs].map((id) => now.get(id))).toEqual([
      'private',
      'private',
      'family',
    ]);
    expect(await audits(owner, 'asset.visibility')).toEqual([
      { actorId: owner.ctx.userId, targetId: own, params: { from: 'family', to: 'private' } },
    ]);
    // Whoever joins to manage the archive finds only what the former member left.
    const admin = await f.person('admin');
    const trash = async (who: Person) =>
      ((await who.get('/trash').expect(200)).body.items as { id: string }[]).map((i) => i.id);
    expect(await trash(admin)).toEqual([theirs]);
    expect((await trash(owner)).sort()).toEqual([own, hidden, theirs].sort());
  });

  it('closes the links of the albums it makes private, and of no other', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const relative = await f.person('member');
    const photo = (await seed(owner)).id;
    const theirs = (await seed(relative)).id;
    const open = async (...added: [Person, string][]) => {
      const { id } = await album(owner);
      for (const [who, assetId] of added) await link(who, id, assetId);
      const secret = await openLink(owner, id);
      await seedZip(owner, id, { storageKey: `test/zip-${id}` });
      return { id, secret };
    };
    const closed = [await open([owner, photo]), await open([owner, photo])];
    const shared = await open([owner, photo], [relative, theirs]);
    await album(owner);
    await leaveAlone(owner);
    const status = async (secret: string) =>
      (
        await request(app.getHttpServer())
          .get(`/links/${secret}`)
          .set('x-forwarded-for', clientIp())
      ).status;
    expect(await status(closed[0]!.secret)).toBe(200);
    expect((await owner.get('/family/shown').expect(200)).body).toMatchObject({ closedLinks: 0 });

    const res = await owner.post('/family/shown/hide').expect(200);
    expect(res.body).toMatchObject({ albums: 1, closedLinks: 2 });
    for (const { secret } of closed) expect(await status(secret)).toBe(404);
    expect(await status(shared.secret)).toBe(200);
    const parked = await app
      .get(FamilyDb)
      .run(owner.ctx, (trx) => trx.selectFrom('orphanObject').select('storageKey').execute());
    expect(parked.map((row) => row.storageKey).sort()).toEqual(
      closed.map(({ id }) => `test/zip-${id}`).sort(),
    );
    const events = await audits(owner, 'album.link-close');
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining(
        closed.map(({ id }) => ({ actorId: owner.ctx.userId, targetId: id, params: {} })),
      ),
    );
    // Done already: nothing more is closed.
    expect((await owner.post('/family/shown/hide').expect(200)).body).toMatchObject({
      closedLinks: 0,
    });
  });

  it('is refused once there are two members, and changes nothing', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    await f.person('member');
    const { id } = await seed(owner);
    const res = await owner.post('/family/shown/hide').expect(409);
    expect(res.body).toEqual({ code: 'NOT_ALONE', params: {} });
    expect((await visibility(owner)).get(id)).toBe('family');
  });

  it('waits for somebody who is joining', async () => {
    const owner = await newFamily().person('owner');
    await leaveAlone(owner);
    const { id } = await seed(owner);
    const user = await createUser(db, uniqueEmail('joining'));
    let answer: Promise<{ status: number }> | undefined;
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('member')
        .values({
          organizationId: owner.ctx.familyId,
          userId: user.id,
          role: 'member',
          createdAt: new Date(),
        })
        .execute();
      answer = owner.post('/family/shown/hide').then((res) => ({ status: res.status }));
      await sql`select pg_sleep(0.5)`.execute(trx);
    });
    expect(await answer).toEqual({ status: 409 });
    expect((await visibility(owner)).get(id)).toBe('family');
  });

  it.each(['member', 'viewer'])('a %s may neither count nor hide', async (role) => {
    const person = await newFamily().person(role);
    await person.get('/family/shown').expect(403);
    await person.post('/family/shown/hide').expect(403);
  });

  it('more than 500 photos go in one request', async () => {
    const owner = await newFamily().person('owner');
    await leaveAlone(owner);
    const { familyId, userId } = owner.ctx;
    await app.get(FamilyDb).run(owner.ctx, (trx) =>
      sql`
        with files as (
          insert into blob (family_id, sha256, size, mime, storage_key, processing_status)
          select ${familyId}::uuid, md5(n::text) || md5('x' || n), 10, 'image/jpeg',
            'test/' || gen_random_uuid(), 'ready'
          from generate_series(1, 501) n
          returning id
        )
        insert into asset (family_id, owner_id, blob_id, kind, original_name, status, visibility)
        select ${familyId}::uuid, ${userId}::uuid, id, 'photo', 'many.jpg', 'ready', 'family'
        from files`.execute(trx),
    );
    expect((await owner.get('/family/shown').expect(200)).body.photos).toBe(501);
    expect((await owner.post('/family/shown/hide').expect(200)).body).toEqual(NOTHING);
  });
});

describe('when who sees a photo changes, its faces are compared again', () => {
  const placed = { suggestedId: null, placedAt: new Date() };
  /** Photos with a face that was looked at and found to be like nobody. */
  async function photo(who: Person, o: Parameters<typeof seed>[1]) {
    const { id } = await seed(who, o);
    return { id, face: await seedFace(who, id, placed) };
  }
  const waits = async (who: Person, faces: string[]) => {
    const rows = await app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx.selectFrom('face').select(['id', 'placedAt']).where('id', 'in', faces).execute(),
      );
    const { rows: jobs } = await sql`select 1 from pgboss.job where name = 'face.group'
      and data->>'familyId' = ${who.ctx.familyId}`.execute(db);
    return { waiting: rows.filter((r) => r.placedAt === null).length, asked: jobs.length > 0 };
  };

  it('shown with an album, by adding to it or by sharing it', async () => {
    const who = await newFamily().person('member');
    const added = await photo(who, { visibility: 'private' });
    const shared = await photo(who, { visibility: 'private' });
    const first = await album(who);
    const second = await album(who, { visibility: 'private' });
    await link(who, second.id, shared.id);
    expect(await waits(who, [added.face, shared.face])).toEqual({ waiting: 0, asked: false });
    await who.post(`/albums/${first.id}/assets`, { ids: [added.id], share: true }).expect(200);
    expect(await waits(who, [added.face])).toEqual({ waiting: 1, asked: true });
    await who.patch(`/albums/${second.id}`, { visibility: 'family', share: true }).expect(200);
    expect(await waits(who, [shared.face])).toEqual({ waiting: 1, asked: true });
  });

  it('hidden all at once, in the trash too', async () => {
    const owner = await newFamily().person('owner');
    const live = await photo(owner, {});
    const trashed = await photo(owner, { deleted: true });
    await leaveAlone(owner);
    await owner.post('/family/shown/hide').expect(200);
    expect(await waits(owner, [live.face, trashed.face])).toEqual({ waiting: 2, asked: true });
  });
});

/** Each locks many photos and faces that answers about faces lock as well. */
describe('ended by a deadlock with somebody else, it is done again, and once', () => {
  afterEach(() => vi.restoreAllMocks());

  /** The next transaction of a family does all it has to, and is rolled back. */
  function deadlockNext() {
    const families = app.get(FamilyDb);
    const run = families.run.bind(families);
    return vi.spyOn(families, 'run').mockImplementationOnce((ctx, work) =>
      run(ctx, async (trx) => {
        await work(trx);
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      }),
    );
  }

  it.each([
    { path: '/family/shown/hide', action: 'asset.visibility', becomes: ['private', false] },
    { path: '/assets/visibility', action: 'asset.visibility', becomes: ['private', false] },
    { path: '/assets/delete', action: 'asset.delete', becomes: ['family', true] },
    { path: '/assets/restore', action: 'asset.restore', becomes: ['family', false] },
  ])('$path', async ({ path, action, becomes }) => {
    const owner = await newFamily().person('owner');
    await leaveAlone(owner);
    const { id } = await seed(owner, { deleted: path === '/assets/restore' });
    await seedFace(owner, id);
    const spy = deadlockNext();
    await owner.post(path, { ids: [id], visibility: 'private' }).expect(200);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
    spy.mockRestore();
    expect(await audits(owner, action)).toHaveLength(1);
    const row = await app
      .get(FamilyDb)
      .run(owner.ctx, (trx) =>
        trx
          .selectFrom('asset')
          .select(['visibility', 'deletedAt'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow(),
      );
    expect([row.visibility, row.deletedAt !== null]).toEqual(becomes);
    const { rows } = await sql`select 1 from pgboss.job where name = 'face.group'
        and data->>'familyId' = ${owner.ctx.familyId}`.execute(db);
    expect(rows.length).toBeLessThanOrEqual(1);
  });
});
