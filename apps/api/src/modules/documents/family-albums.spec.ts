import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../database/index.js';
import { leaveFamilyAlbums } from '../assets/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type AlbumBody, albumKit } from '../albums/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, joined, album, link, inFamily } = albumKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const IN_ALBUMS = { code: 'IN_FAMILY_ALBUMS', params: {} };

const hide = (who: Person, ids: string[], leaveAlbums?: unknown) =>
  who.post('/assets/visibility', { ids, visibility: 'private', leaveAlbums });

/** What an album holds, whoever sees it. */
const held = async (who: Person, albumId: string) =>
  (
    await inFamily(who, (trx) =>
      trx.selectFrom('albumAsset').select('assetId').where('albumId', '=', albumId).execute(),
    )
  ).map((row) => row.assetId);

const visibilityOf = (who: Person, id: string) =>
  inFamily(who, async (trx) => {
    const row = trx.selectFrom('asset').select('visibility').where('id', '=', id);
    return (await row.executeTakeFirstOrThrow()).visibility;
  });

/** The albums' events about photos taken out, by album. */
const removals = async (who: Person) =>
  inFamily(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['actorId', 'targetId', 'params'])
      .where('familyId', '=', who.ctx.familyId)
      .where('action', '=', 'album.remove')
      .execute(),
  );

const tombstones = async (who: Person) =>
  (
    await inFamily(who, (trx) =>
      trx
        .selectFrom('tombstone')
        .select('entityId')
        .where('familyId', '=', who.ctx.familyId)
        .where('entityType', '=', 'album_asset')
        .execute(),
    )
  ).map((row) => row.entityId);

const read = async (who: Person, albumId: string) =>
  (await who.get(`/albums/${albumId}`).expect(200)).body as AlbumBody;

describe('a photo made private (A17)', () => {
  it('is refused while it is in a family album and nobody has agreed', async () => {
    const me = await newFamily().person();
    const [a, b] = [await seed(me), await seed(me)];
    const trip = await album(me);
    await link(me, trip.id, b.id);
    expect((await hide(me, [a.id, b.id]).expect(409)).body).toEqual(IN_ALBUMS);
    expect((await hide(me, [b.id], false).expect(409)).body).toEqual(IN_ALBUMS);
    for (const { id } of [a, b]) expect(await visibilityOf(me, id)).toBe('family');
    expect(await held(me, trip.id)).toEqual([b.id]);
    // The flag is for those in albums only.
    await hide(me, [a.id]).expect(200);
  });

  it('leaves every family album, others’ too, and stays in private ones', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person()];
    const [photo, other] = [await seed(me), await seed(me)];
    const mine = await album(me, { title: 'Mine' });
    const theirs = await album(relative, { title: 'Theirs' });
    const secret = await album(me, { visibility: 'private' });
    const rows = [
      await link(me, mine.id, photo.id),
      await link(relative, theirs.id, photo.id),
      await link(me, secret.id, photo.id),
    ];
    await link(me, mine.id, other.id);
    await me.patch(`/albums/${mine.id}`, { coverAssetId: photo.id }).expect(200);
    const before = await inFamily(me, (trx) =>
      trx.selectFrom('album').select('updatedAt').where('id', '=', theirs.id).executeTakeFirst(),
    );

    const { body } = await hide(me, [photo.id], true).expect(200);
    expect(body).toEqual({ changed: [photo.id] });
    expect(await held(me, mine.id)).toEqual([other.id]);
    expect(await held(me, theirs.id)).toEqual([]);
    expect(await held(me, secret.id)).toEqual([photo.id]);
    expect((await read(me, mine.id)).coverAssetId).toBe(other.id);
    expect((await tombstones(me)).sort()).toEqual(rows.slice(0, 2).sort());
    const event = { actorId: me.ctx.userId, params: { assetIds: [photo.id] } };
    const events = await removals(me);
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([mine.id, theirs.id].map((targetId) => ({ ...event, targetId }))),
    );
    const after = await inFamily(me, (trx) =>
      trx.selectFrom('album').select('updatedAt').where('id', '=', theirs.id).executeTakeFirst(),
    );
    expect(after!.updatedAt.getTime()).toBeGreaterThan(before!.updatedAt.getTime());

    // Shown again, it is in no album by itself.
    await me
      .post('/assets/visibility', { ids: [photo.id], visibility: 'family', leaveAlbums: true })
      .expect(200);
    expect(await held(me, mine.id)).toEqual([other.id]);
  });

  it('refuses a flag that is no boolean', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    expect((await hide(me, [id], 'yes').expect(400)).body).toEqual({
      ...{ code: 'INVALID_REQUEST', params: { field: 'leaveAlbums' } },
    });
  });

  it('asks nothing for a document, whose place in an album nobody sees', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    const trip = await album(me);
    await link(me, trip.id, id);
    await me.post('/assets/kind', { ids: [id], kind: 'document' }).expect(200);
    await hide(me, [id]).expect(200);
    expect(await held(me, trip.id)).toEqual([]);
  });

  it('leaves them as a page of a private document', async () => {
    const me = await newFamily().person();
    const [shown, secret] = [await seed(me), await seed(me, { visibility: 'private' })];
    const trip = await album(me);
    await link(me, trip.id, shown.id);
    await me.post('/documents/join', { assetIds: [shown.id, secret.id] }).expect(201);
    expect(await visibilityOf(me, shown.id)).toBe('private');
    expect(await held(me, trip.id)).toEqual([]);

    const page = await seed(me);
    await link(me, trip.id, page.id);
    const { id } = await joined(me, [page, {}]);
    await hide(me, [id]).expect(200);
    expect(await held(me, trip.id)).toEqual([]);
  });

  it('leaves the albums that stay the family’s when somebody alone hides everything', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person('owner'), await family.person()];
    const [photo, trashed] = [await seed(me), await seed(me, { deleted: true })];
    const theirs = await seed(relative);
    const [mine, shared] = [await album(me), await album(me)];
    for (const { id } of [photo, trashed]) {
      await link(me, mine.id, id);
      await link(me, shared.id, id);
    }
    await link(relative, shared.id, theirs.id);
    await db
      .deleteFrom('member')
      .where('organizationId', '=', me.ctx.familyId)
      .where('userId', '!=', me.ctx.userId)
      .execute();
    await me.post('/family/shown/hide').expect(200);
    expect((await held(me, mine.id)).sort()).toEqual([photo.id, trashed.id].sort());
    expect(await held(me, shared.id)).toEqual([theirs.id]);
  });
});

/** Waits until somebody waits for a lock on a photo. */
const untilBlocked = () =>
  vi.waitFor(
    async () => {
      const { rows } = await sql`select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query like '%asset%'`.execute(db);
      expect(rows).toHaveLength(1);
    },
    { timeout: 3000 },
  );

describe('a photo hidden while a relative adds it to a family album', () => {
  const both = async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person()];
    return { me, relative, photo: await seed(me), trip: await album(relative) };
  };

  it('is not found by who comes second', async () => {
    const { me, relative, photo, trip } = await both();
    let added: Promise<{ status: number }> | undefined;
    await inFamily(me, async (trx) => {
      await trx.selectFrom('asset').select('id').where('id', '=', photo.id).forUpdate().execute();
      added = relative
        .post(`/albums/${trip.id}/assets`, { ids: [photo.id] })
        .then(({ status }) => ({ status }));
      await untilBlocked();
      const hidden = trx.updateTable('asset').set({ visibility: 'private' });
      await hidden.where('id', '=', photo.id).execute();
      await leaveFamilyAlbums(trx, me.ctx, [photo.id]);
    });
    expect(await added).toEqual({ status: 404 });
    expect(await held(me, trip.id)).toEqual([]);
  });

  it('leaves the album it was put into first', async () => {
    const { me, relative, photo, trip } = await both();
    const other = await seed(me);
    let hidden: Promise<{ status: number }> | undefined;
    await inFamily(relative, async (trx) => {
      const { familyId, userId: addedBy } = relative.ctx;
      const rows = [photo, other].map(({ id: assetId }) => ({
        ...{ familyId, albumId: trip.id, assetId, addedBy },
      }));
      await trx.insertInto('albumAsset').values(rows).execute();
      hidden = hide(me, [photo.id], true).then(({ status }) => ({ status }));
      await untilBlocked();
    });
    expect(await hidden).toEqual({ status: 200 });
    expect(await held(me, trip.id)).toEqual([other.id]);
    expect((await hide(me, [other.id]).expect(409)).body).toEqual(IN_ALBUMS);
  });
});

const refused = (count: number) => ({ code: 'PRIVATE_PHOTOS', params: { count } });

describe('private photos brought into a family album (A17)', () => {
  const add = (who: Person, albumId: string, ids: string[], share?: boolean) =>
    who.post(`/albums/${albumId}/assets`, { ids, share });
  const open = (who: Person, albumId: string, share?: boolean) =>
    who.patch(`/albums/${albumId}`, { visibility: 'family', share });

  it('are refused until the person agrees to show them', async () => {
    const me = await newFamily().person();
    const [a, b, shown] = [
      await seed(me, { visibility: 'private' }),
      await seed(me, { visibility: 'private', kind: 'video' }),
      await seed(me),
    ];
    const ids = [a.id, b.id, shown.id];
    const trip = await album(me);
    expect((await add(me, trip.id, ids).expect(409)).body).toEqual(refused(2));
    expect((await add(me, trip.id, ids, false).expect(409)).body).toEqual(refused(2));
    expect(await held(me, trip.id)).toEqual([]);
    const { body } = await add(me, trip.id, ids, true).expect(200);
    expect(body).toMatchObject({ added: 3, alreadyThere: 0 });
    expect((body as { shared: string[] }).shared.sort()).toEqual([a.id, b.id].sort());
    expect(await visibilityOf(me, a.id)).toBe('family');
  });

  it('go into a private album unasked', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me, { visibility: 'private' });
    const secret = await album(me, { visibility: 'private' });
    expect((await add(me, secret.id, [id]).expect(200)).body).toMatchObject({ shared: [] });
    expect(await visibilityOf(me, id)).toBe('private');
  });

  it('keep a private album from becoming the family’s until the person agrees', async () => {
    const me = await newFamily().person();
    const [hidden, shown] = [await seed(me, { visibility: 'private' }), await seed(me)];
    const secret = await album(me, { title: 'Before', visibility: 'private' });
    for (const { id } of [hidden, shown]) await link(me, secret.id, id);
    const both = { title: 'After', visibility: 'family' };
    expect((await me.patch(`/albums/${secret.id}`, both).expect(409)).body).toEqual(refused(1));
    expect(await read(me, secret.id)).toMatchObject({ title: 'Before', visibility: 'private' });
    expect((await open(me, secret.id, true).expect(200)).body).toMatchObject({
      ...{ visibility: 'family', count: 2, ownPrivateCount: 0 },
    });
    expect(await visibilityOf(me, hidden.id)).toBe('family');
  });

  it('leave without a word when they are not the person’s to show', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person()];
    const secret = await album(me, { visibility: 'private' });
    const shown = await seed(me);
    const document = await seed(me, { kind: 'document', visibility: 'private' });
    const trashed = await seed(me, { visibility: 'private', deleted: true });
    const theirs = await seed(relative, { visibility: 'private' });
    await link(me, secret.id, shown.id);
    const rows = [];
    for (const { id } of [document, trashed, theirs]) rows.push(await link(me, secret.id, id));
    const { body } = await open(me, secret.id).expect(200);
    expect(body).toMatchObject({ visibility: 'family', count: 1, ownPrivateCount: 0 });
    expect(JSON.stringify(body)).not.toContain(theirs.id);
    expect(await held(me, secret.id)).toEqual([shown.id]);
    expect((await tombstones(me)).sort()).toEqual(rows.sort());
    expect(await visibilityOf(me, theirs.id)).toBe('private');
  });

  /** Runs `change` while `photo` is being hidden by its owner. */
  const whileHidden = async (who: Person, id: string, change: () => PromiseLike<Response>) => {
    let answer: Promise<Pick<Response, 'status' | 'body'>> | undefined;
    await inFamily(who, async (trx) => {
      await trx.selectFrom('asset').select('id').where('id', '=', id).forUpdate().execute();
      answer = Promise.resolve(change()).then(({ status, body }) => ({
        ...{ status, body: body as unknown },
      }));
      await untilBlocked();
      const hidden = trx.updateTable('asset').set({ visibility: 'private' });
      await hidden.where('id', '=', id).execute();
      await leaveFamilyAlbums(trx, who.ctx, [id]);
    });
    return answer;
  };

  it('are noticed when hidden while they are added or their album is shown', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    const [trip, secret] = [await album(me), await album(me, { visibility: 'private' })];
    await link(me, secret.id, id);
    const no = { status: 409, body: refused(1) };
    expect(await whileHidden(me, id, () => add(me, trip.id, [id]))).toEqual(no);
    await me.post('/assets/visibility', { ids: [id], visibility: 'family' }).expect(200);
    expect(await whileHidden(me, id, () => open(me, secret.id))).toEqual(no);
    expect(await held(me, trip.id)).toEqual([]);
    expect((await read(me, secret.id)).visibility).toBe('private');
  });

  it('of a relative leave an album that is shown while they are hidden', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person()];
    const theirs = await seed(relative);
    const secret = await album(me, { visibility: 'private' });
    await link(me, secret.id, theirs.id);
    const answer = await whileHidden(relative, theirs.id, () => open(me, secret.id));
    expect(answer).toMatchObject({ status: 200, body: { visibility: 'family', count: 0 } });
    expect(await held(me, secret.id)).toEqual([]);
  });

  it('leave an album that was shown just before they were hidden', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person()];
    const theirs = await seed(relative);
    const secret = await album(me, { visibility: 'private' });
    await link(me, secret.id, theirs.id);
    let hidden: Promise<{ status: number }> | undefined;
    await inFamily(me, async (trx) => {
      await trx.selectFrom('asset').select('id').where('id', '=', theirs.id).forUpdate().execute();
      hidden = hide(relative, [theirs.id], true).then(({ status }) => ({ status }));
      await untilBlocked();
      const shown = trx.updateTable('album').set({ visibility: 'family' });
      await shown.where('id', '=', secret.id).execute();
    });
    expect(await hidden).toEqual({ status: 200 });
    expect(await held(me, secret.id)).toEqual([]);
  });
});

describe('POST /assets/family-albums', () => {
  const holding = async (who: Person, ids: string[]) =>
    (await who.post('/assets/family-albums', { ids }).expect(200)).body as { albums: object[] };

  it('names the family albums that hold one’s own photos, by title', async () => {
    const family = newFamily();
    const [me, relative] = [await family.person(), await family.person('viewer')];
    const [a, b, c] = [await seed(me), await seed(me), await seed(me)];
    const theirs = await seed(relative);
    const trashed = await seed(me, { deleted: true });
    const [second, first] = [await album(me, { title: 'Б' }), await album(me, { title: 'А' })];
    const secret = await album(me, { title: 'Secret', visibility: 'private' });
    for (const { id } of [a, b, theirs, trashed]) await link(me, second.id, id);
    await link(me, first.id, a.id);
    await link(me, secret.id, c.id);
    const ids = [a, b, c, theirs, trashed].map((asset) => asset.id);
    expect(await holding(me, ids)).toEqual({
      albums: [
        { id: first.id, title: 'А', assetIds: [a.id] },
        { id: second.id, title: 'Б', assetIds: [a.id, b.id].sort() },
      ],
    });
    expect(await holding(relative, [theirs.id])).toEqual({
      albums: [{ id: second.id, title: 'Б', assetIds: [theirs.id] }],
    });
    expect(await holding(me, [c.id])).toEqual({ albums: [] });
    expect(await holding(await newFamily().person(), ids)).toEqual({ albums: [] });
  });

  it('refuses what is no list of ids', async () => {
    const me = await newFamily().person();
    await me.post('/assets/family-albums', { ids: [] }).expect(400);
  });
});
