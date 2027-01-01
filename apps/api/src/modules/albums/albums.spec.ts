import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type AlbumBody, type Person, albumKit, startAlbumsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link } = albumKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startAlbumsApp());
});
afterAll(() => app.close());

const audits = (who: Person, albumId: string, action: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params', 'targetType'])
        .where('targetId', '=', albumId)
        .where('action', '=', action)
        .execute(),
    );

const listIds = async (who: Person) =>
  ((await who.get('/albums').expect(200)).body.albums as AlbumBody[]).map((a) => a.id);

const notFound = { code: 'ALBUM_NOT_FOUND', params: {} };

describe('albums', () => {
  it('a member creates a family album; everyone in the family sees it, empty', async () => {
    const f = newFamily();
    const member = await f.person('member');
    const viewer = await f.person('viewer');
    const admin = await f.person('admin');
    const other = await f.person('member');
    const created = await album(member, { title: 'Trip' });
    expect(created).toMatchObject({
      title: 'Trip',
      visibility: 'family',
      authorId: member.ctx.userId,
      coverAssetId: null,
      count: 0,
      ownPrivateCount: 0,
    });
    for (const who of [viewer, admin, other]) {
      const res = await who.get(`/albums/${created.id}`).expect(200);
      expect(res.body).toMatchObject({ id: created.id, count: 0 });
      expect(await listIds(who)).toContain(created.id);
    }
    expect(await audits(member, created.id, 'album.create')).toEqual([
      { actorId: member.ctx.userId, params: { visibility: 'family' }, targetType: 'album' },
    ]);
  });

  it("a viewer can't create", async () => {
    const viewer = await newFamily().person('viewer');
    // The permission guard refuses before the service; its body comes from the app's error filter.
    await viewer.post('/albums', { title: 'X', visibility: 'family' }).expect(403);
    expect(await listIds(viewer)).toEqual([]);
  });

  it('trims the title; an empty or 201-char title is INVALID_REQUEST', async () => {
    const member = await newFamily().person('member');
    const res = await member
      .post('/albums', { title: '  Dacha  ', visibility: 'family' })
      .expect(201);
    expect(res.body.title).toBe('Dacha');
    for (const title of ['   ', 'x'.repeat(201), 5]) {
      const bad = await member.post('/albums', { title, visibility: 'family' }).expect(400);
      expect(bad.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'title' } });
    }
    const ok = await member.post('/albums', { title: 'x'.repeat(200), visibility: 'family' });
    expect(ok.status).toBe(201);
    const badVis = await member.post('/albums', { title: 'A', visibility: 'secret' }).expect(400);
    expect(badVis.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'visibility' } });
  });

  it('a private album is seen only by its author; an owner gets ALBUM_NOT_FOUND', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const owner = await f.person('owner');
    const mine = await album(author, { visibility: 'private' });
    await author.get(`/albums/${mine.id}`).expect(200);
    expect(await listIds(author)).toContain(mine.id);
    expect((await owner.get(`/albums/${mine.id}`).expect(404)).body).toEqual(notFound);
    expect(await listIds(owner)).not.toContain(mine.id);
    expect((await owner.patch(`/albums/${mine.id}`, { title: 'X' }).expect(404)).body).toEqual(
      notFound,
    );
    expect((await owner.del(`/albums/${mine.id}`).expect(404)).body).toEqual(notFound);
  });

  it("another family's album and a malformed id are ALBUM_NOT_FOUND", async () => {
    const theirs = await album(await newFamily().person('member'));
    const me = await newFamily().person('owner');
    expect((await me.get(`/albums/${theirs.id}`).expect(404)).body).toEqual(notFound);
    expect((await me.get('/albums/not-a-uuid').expect(404)).body).toEqual(notFound);
    expect(await listIds(me)).toEqual([]);
  });

  it('rename: the author and an admin may, another member may not', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const admin = await f.person('admin');
    const a = await album(author, { title: 'One' });
    const res = await author.patch(`/albums/${a.id}`, { title: ' Two ' }).expect(200);
    expect(res.body.title).toBe('Two');
    expect((await other.patch(`/albums/${a.id}`, { title: 'X' }).expect(403)).body.code).toBe(
      'FORBIDDEN',
    );
    await admin.patch(`/albums/${a.id}`, { title: 'Three' }).expect(200);
    expect(await audits(author, a.id, 'album.rename')).toEqual([
      { actorId: author.ctx.userId, params: { from: 'One', to: 'Two' }, targetType: 'album' },
      { actorId: admin.ctx.userId, params: { from: 'Two', to: 'Three' }, targetType: 'album' },
    ]);
    const empty = await author.patch(`/albums/${a.id}`, {}).expect(400);
    expect(empty.body.code).toBe('INVALID_REQUEST');
  });

  it('delete: the author and an owner may; links go, photos and a tombstone stay', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const owner = await f.person('owner');
    const photo = await seed(author);
    const a = await album(author);
    await link(author, a.id, photo.id);
    expect((await other.del(`/albums/${a.id}`).expect(403)).body.code).toBe('FORBIDDEN');
    await owner.del(`/albums/${a.id}`).expect(204);
    await author.get(`/albums/${a.id}`).expect(404);
    const rows = await app.get(FamilyDb).run(author.ctx, async (trx) => ({
      links: await trx.selectFrom('albumAsset').select('id').where('albumId', '=', a.id).execute(),
      tombstones: await trx
        .selectFrom('tombstone')
        .select('entityType')
        .where('entityId', '=', a.id)
        .execute(),
      asset: await trx
        .selectFrom('asset')
        .select('deletedAt')
        .where('id', '=', photo.id)
        .executeTakeFirst(),
    }));
    expect(rows.links).toEqual([]);
    expect(rows.tombstones).toEqual([{ entityType: 'album' }]);
    expect(rows.asset).toEqual({ deletedAt: null });
    expect(await audits(author, a.id, 'album.delete')).toHaveLength(1);
    const own = await album(author);
    await author.del(`/albums/${own.id}`).expect(204);
  });

  it('only the author switches visibility; family to private is refused once others added', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const admin = await f.person('admin');
    const a = await album(author);
    const mine = await seed(author);
    await link(author, a.id, mine.id);
    expect(
      (await admin.patch(`/albums/${a.id}`, { visibility: 'private' }).expect(403)).body.code,
    ).toBe('FORBIDDEN');
    const ok = await author.patch(`/albums/${a.id}`, { visibility: 'private' }).expect(200);
    expect(ok.body.visibility).toBe('private');
    await author.patch(`/albums/${a.id}`, { visibility: 'family' }).expect(200);
    const theirs = await seed(other);
    await link(other, a.id, theirs.id);
    const refused = await author.patch(`/albums/${a.id}`, { visibility: 'private' }).expect(409);
    expect(refused.body).toEqual({ code: 'ALBUM_HAS_OTHERS_PHOTOS', params: {} });
    expect(await audits(author, a.id, 'album.visibility')).toEqual([
      {
        actorId: author.ctx.userId,
        params: { from: 'family', to: 'private' },
        targetType: 'album',
      },
      {
        actorId: author.ctx.userId,
        params: { from: 'private', to: 'family' },
        targetType: 'album',
      },
    ]);
  });

  it("private to family with share makes the author's private photos family", async () => {
    const f = newFamily();
    const author = await f.person('member');
    const a = await album(author, { visibility: 'private' });
    const p1 = await seed(author, { visibility: 'private' });
    const p2 = await seed(author, { visibility: 'private' });
    await link(author, a.id, p1.id);
    await link(author, a.id, p2.id);
    expect((await author.get(`/albums/${a.id}`).expect(200)).body.ownPrivateCount).toBe(2);
    await author.patch(`/albums/${a.id}`, { visibility: 'family' }).expect(200);
    await author.patch(`/albums/${a.id}`, { visibility: 'private' }).expect(200);
    const kept = await author.get(`/albums/${a.id}`).expect(200);
    expect(kept.body.ownPrivateCount).toBe(2);
    const res = await author
      .patch(`/albums/${a.id}`, { visibility: 'family', share: true })
      .expect(200);
    expect(res.body).toMatchObject({ visibility: 'family', ownPrivateCount: 0, count: 2 });
  });

  it('lists newest first with the rights of each role', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const member = await f.person('member');
    const admin = await f.person('admin');
    const viewer = await f.person('viewer');
    const first = await album(author, { title: 'First' });
    const second = await album(author, { title: 'Second' });
    const rights = async (who: Person) => {
      const list = (await who.get('/albums').expect(200)).body.albums as AlbumBody[];
      expect(list.map((a) => a.id)).toEqual([second.id, first.id]);
      const { canEdit, canDelete, canAdd, canChangeVisibility } = list[0]!;
      const { canOpenLink, canCloseLink } = list[0]!;
      expect(list[0]!.linkOpen).toBe(false);
      return { canEdit, canDelete, canAdd, canChangeVisibility, canOpenLink, canCloseLink };
    };
    expect(await rights(author)).toEqual({
      canEdit: true,
      canDelete: true,
      canAdd: true,
      canChangeVisibility: true,
      canOpenLink: true,
      canCloseLink: true,
    });
    expect(await rights(member)).toEqual({
      canEdit: false,
      canDelete: false,
      canAdd: true,
      canChangeVisibility: false,
      canOpenLink: false,
      canCloseLink: false,
    });
    expect(await rights(admin)).toEqual({
      canEdit: true,
      canDelete: true,
      canAdd: true,
      canChangeVisibility: false,
      canOpenLink: true,
      canCloseLink: true,
    });
    expect(await rights(viewer)).toEqual({
      canEdit: false,
      canDelete: false,
      canAdd: false,
      canChangeVisibility: false,
      canOpenLink: false,
      canCloseLink: false,
    });
  });
});

it('an album tells the version of the cover the caller sees (A8c)', async () => {
  const f = newFamily();
  const [author, other] = [await f.person(), await f.person()];
  const trip = await album(author, { title: 'Trip' });
  const seen = async (who: Person) => (await who.get(`/albums/${trip.id}`).expect(200)).body;
  expect(await seen(author)).toMatchObject({ coverAssetId: null, coverPictureVersion: 0 });
  const hidden = await seed(author, { visibility: 'private' });
  const shared = await seed(author);
  await link(author, trip.id, hidden.id);
  await link(author, trip.id, shared.id);
  await withCopy(app, author.ctx, hidden.id);
  expect(await seen(author)).toMatchObject({ coverAssetId: hidden.id, coverPictureVersion: 1 });
  expect(await seen(other)).toMatchObject({ coverAssetId: shared.id, coverPictureVersion: 0 });
});
