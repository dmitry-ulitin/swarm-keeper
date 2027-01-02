import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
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

interface Item {
  id: string;
  canRemove: boolean;
}

const page = async (who: Person, albumId: string, query = '') =>
  (await who.get(`/albums/${albumId}/assets${query}`).expect(200)).body as {
    items: Item[];
    nextCursor: string | null;
  };
const ids = async (who: Person, albumId: string) =>
  (await page(who, albumId)).items.map((i) => i.id);
const header = async (who: Person, albumId: string) =>
  (await who.get(`/albums/${albumId}`).expect(200)).body as AlbumBody;
const at = (day: number) => `2024-05-${String(day).padStart(2, '0')}T10:00:00.000`;

const rows = <T>(
  who: Person,
  fn: (trx: Parameters<Parameters<FamilyDb['run']>[1]>[0]) => Promise<T>,
) => app.get(FamilyDb).run(who.ctx, fn);

describe('album contents', () => {
  it('says which photos are the caller’s own favorites', async () => {
    const family = newFamily();
    const [author, viewer] = [await family.person('member'), await family.person('viewer')];
    const a = await album(author, { visibility: 'family' });
    const one = await seed(author, { takenAtLocal: at(1) });
    const two = await seed(author, { takenAtLocal: at(2) });
    await author.post(`/albums/${a.id}/assets`, { ids: [one.id, two.id] }).expect(200);
    await author.post('/assets/favorite', { ids: [one.id], favorite: true }).expect(200);
    await viewer.post('/assets/favorite', { ids: [two.id], favorite: true }).expect(200);
    const stars = async (who: Person) =>
      ((await page(who, a.id)).items as (Item & { favorite: boolean })[]).map((i) => i.favorite);
    expect(await stars(author)).toEqual([true, false]);
    expect(await stars(viewer)).toEqual([false, true]);
  });

  it('pages oldest first', async () => {
    const author = await newFamily().person('member');
    const a = await album(author);
    const made = [];
    for (const day of [5, 1, 3, 2, 4]) made.push(await seed(author, { takenAtLocal: at(day) }));
    await author.post(`/albums/${a.id}/assets`, { ids: made.map((m) => m.id) }).expect(200);
    const byDay = [made[1]!, made[3]!, made[2]!, made[4]!, made[0]!].map((m) => m.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const p = await page(author, a.id, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...p.items.map((i) => i.id));
      cursor = p.nextCursor;
      pages++;
    } while (cursor);
    expect(seen).toEqual(byDay);
    expect(pages).toBe(3);
    await author.get(`/albums/${a.id}/assets?cursor=junk`).expect(400);
  });

  it("members add their own and the family's photos; adding again is a no-op", async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const shared = await seed(author);
    const theirs = await seed(other);
    const res = await other
      .post(`/albums/${a.id}/assets`, { ids: [shared.id, theirs.id] })
      .expect(200);
    expect(res.body).toEqual({ added: 2, alreadyThere: 0, shared: [] });
    const again = await author.post(`/albums/${a.id}/assets`, { ids: [shared.id] }).expect(200);
    expect(again.body).toEqual({ added: 0, alreadyThere: 1, shared: [] });
    expect((await header(author, a.id)).count).toBe(2);
    const audit = await rows(author, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params'])
        .where('targetId', '=', a.id)
        .where('action', '=', 'album.add')
        .orderBy('at')
        .execute(),
    );
    expect(audit[0]).toEqual({
      actorId: other.ctx.userId,
      params: { assetIds: [shared.id, theirs.id], shared: [] },
    });
  });

  it("a viewer can't add; someone else's private photo or a document is NOT_FOUND", async () => {
    const f = newFamily();
    const author = await f.person('member');
    const viewer = await f.person('viewer');
    const other = await f.person('member');
    const a = await album(author);
    const photo = await seed(author);
    await viewer.post(`/albums/${a.id}/assets`, { ids: [photo.id] }).expect(403);
    const secret = await seed(other, { visibility: 'private' });
    const res = await author
      .post(`/albums/${a.id}/assets`, { ids: [photo.id, secret.id] })
      .expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: { id: secret.id } });
    const doc = await seed(author, { mime: 'application/pdf' });
    await rows(author, (trx) =>
      trx.updateTable('asset').set({ kind: 'document' }).where('id', '=', doc.id).execute(),
    );
    await author.post(`/albums/${a.id}/assets`, { ids: [doc.id] }).expect(404);
    expect((await header(author, a.id)).count).toBe(0);
  });

  it("share makes only the caller's own private photos family", async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const own = await seed(author, { visibility: 'private' });
    const ownFamily = await seed(author);
    const theirs = await seed(other);
    const res = await author
      .post(`/albums/${a.id}/assets`, { ids: [own.id, ownFamily.id, theirs.id], share: true })
      .expect(200);
    expect(res.body).toEqual({ added: 3, alreadyThere: 0, shared: [own.id] });
    expect((await header(other, a.id)).count).toBe(3);
    const visAudit = await rows(author, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select('targetId')
        .where('action', '=', 'asset.visibility')
        .where('targetId', 'in', [own.id, ownFamily.id, theirs.id])
        .execute(),
    );
    expect(visAudit).toEqual([{ targetId: own.id }]);
  });

  it("another member's private photo stays out of count, pages and cover", async () => {
    const f = newFamily();
    const a1 = await f.person('member');
    const b = await f.person('member');
    const a = await album(a1);
    const secret = await seed(a1, { visibility: 'private', takenAtLocal: at(1) });
    const open = await seed(a1, { takenAtLocal: at(2) });
    // No route makes such an album any more (A17); nobody would be told of it anyway.
    for (const { id } of [secret, open]) await link(a1, a.id, id);
    expect(await ids(a1, a.id)).toEqual([secret.id, open.id]);
    expect(await ids(b, a.id)).toEqual([open.id]);
    expect((await header(b, a.id)).count).toBe(1);
    expect((await header(a1, a.id)).coverAssetId).toBe(secret.id);
    expect((await header(b, a.id)).coverAssetId).toBe(open.id);
    await a1.patch(`/albums/${a.id}`, { coverAssetId: secret.id }).expect(200);
    expect((await header(b, a.id)).coverAssetId).toBe(open.id);
    const listed = (await b.get('/albums').expect(200)).body.albums as AlbumBody[];
    expect(listed[0]).toMatchObject({ count: 1, coverAssetId: open.id });
  });

  it('a trashed cover falls back, and is the cover again when restored', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const first = await seed(author);
    const chosen = await seed(author);
    await author.post(`/albums/${a.id}/assets`, { ids: [first.id, chosen.id] }).expect(200);
    const set = await author.patch(`/albums/${a.id}`, { coverAssetId: chosen.id }).expect(200);
    expect(set.body.coverAssetId).toBe(chosen.id);
    await author.post('/assets/delete', { ids: [chosen.id] }).expect(200);
    expect((await header(other, a.id)).coverAssetId).toBe(first.id);
    expect(await ids(other, a.id)).toEqual([first.id]);
    await author.post('/assets/restore', { ids: [chosen.id] }).expect(200);
    expect((await header(other, a.id)).coverAssetId).toBe(chosen.id);
    expect((await header(other, a.id)).count).toBe(2);
  });

  it('a cover made a document hides from the album and comes back as a photo', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const a = await album(author);
    const first = await seed(author);
    const chosen = await seed(author);
    await author.post(`/albums/${a.id}/assets`, { ids: [first.id, chosen.id] }).expect(200);
    await author.patch(`/albums/${a.id}`, { coverAssetId: chosen.id }).expect(200);
    const tombstones = () =>
      rows(author, (trx) => trx.selectFrom('tombstone').select('entityId').execute());
    const before = await tombstones();

    await author.post('/assets/kind', { ids: [chosen.id], kind: 'document' }).expect(200);
    expect(await header(author, a.id)).toMatchObject({ count: 1, coverAssetId: first.id });
    expect(await ids(author, a.id)).toEqual([first.id]);

    await author.post('/assets/kind', { ids: [chosen.id], kind: 'photo' }).expect(200);
    expect(await header(author, a.id)).toMatchObject({ count: 2, coverAssetId: chosen.id });
    expect((await ids(author, a.id)).sort()).toEqual([first.id, chosen.id].sort());
    expect(await tombstones()).toEqual(before);
  });

  it('the cover must be a photo of the album the caller sees; only editors pick it', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const inside = await seed(author);
    const outside = await seed(author);
    await author.post(`/albums/${a.id}/assets`, { ids: [inside.id] }).expect(200);
    const bad = await author.patch(`/albums/${a.id}`, { coverAssetId: outside.id }).expect(400);
    expect(bad.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'coverAssetId' } });
    await other.patch(`/albums/${a.id}`, { coverAssetId: inside.id }).expect(403);
    await author.patch(`/albums/${a.id}`, { coverAssetId: inside.id }).expect(200);
    const audit = await rows(author, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select('params')
        .where('targetId', '=', a.id)
        .where('action', '=', 'album.cover')
        .execute(),
    );
    expect(audit).toEqual([{ params: { assetId: inside.id } }]);
  });

  it('500 mixed ids count exactly; 501 are refused', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const made: string[] = [];
    const privates: string[] = [];
    for (let i = 0; i < 500; i++) {
      if (i % 4 === 0) {
        const p = await seed(author, { visibility: 'private' });
        privates.push(p.id);
        made.push(p.id);
      } else made.push((await seed(i % 4 === 1 ? other : author)).id);
    }
    await author
      .post(`/albums/${a.id}/assets`, {
        ids: made.filter((id) => !privates.includes(id)).slice(0, 100),
      })
      .expect(200);
    const res = await author.post(`/albums/${a.id}/assets`, { ids: made, share: true }).expect(200);
    expect(res.body.added).toBe(400);
    expect(res.body.alreadyThere).toBe(100);
    expect([...res.body.shared].sort()).toEqual([...privates].sort());
    const tooMany = await author
      .post(`/albums/${a.id}/assets`, { ids: [...made, (await seed(author)).id] })
      .expect(400);
    expect(tooMany.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'ids' } });
  }, 60_000);

  it('removal: the adder, the album author and an admin may; others may not', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const adder = await f.person('member');
    const stranger = await f.person('member');
    const admin = await f.person('admin');
    const a = await album(author);
    const p1 = await seed(adder);
    const p2 = await seed(adder);
    const p3 = await seed(adder);
    await adder.post(`/albums/${a.id}/assets`, { ids: [p1.id, p2.id, p3.id] }).expect(200);
    expect((await page(stranger, a.id)).items.every((i) => !i.canRemove)).toBe(true);
    expect((await page(adder, a.id)).items.every((i) => i.canRemove)).toBe(true);
    expect((await page(author, a.id)).items.every((i) => i.canRemove)).toBe(true);
    const refused = await stranger
      .post(`/albums/${a.id}/assets/remove`, { ids: [p1.id] })
      .expect(403);
    expect(refused.body).toEqual({ code: 'FORBIDDEN', params: { id: p1.id } });
    const linkIds = await rows(author, (trx) =>
      trx.selectFrom('albumAsset').select(['id', 'assetId']).where('albumId', '=', a.id).execute(),
    );
    await author.patch(`/albums/${a.id}`, { coverAssetId: p1.id }).expect(200);
    expect(
      (await adder.post(`/albums/${a.id}/assets/remove`, { ids: [p1.id] }).expect(200)).body,
    ).toEqual({ removed: [p1.id] });
    await author.post(`/albums/${a.id}/assets/remove`, { ids: [p2.id] }).expect(200);
    await admin.post(`/albums/${a.id}/assets/remove`, { ids: [p3.id] }).expect(200);
    expect(await ids(author, a.id)).toEqual([]);
    const notIn = await author.post(`/albums/${a.id}/assets/remove`, { ids: [p1.id] }).expect(404);
    expect(notIn.body).toEqual({ code: 'NOT_FOUND', params: { id: p1.id } });
    const after = await rows(author, async (trx) => ({
      tombstones: (
        await trx
          .selectFrom('tombstone')
          .select('entityId')
          .where('entityType', '=', 'album_asset')
          .where(
            'entityId',
            'in',
            linkIds.map((l) => l.id),
          )
          .execute()
      ).length,
      cover: (
        await trx
          .selectFrom('album')
          .select('coverAssetId')
          .where('id', '=', a.id)
          .executeTakeFirst()
      )?.coverAssetId,
      removes: (
        await trx
          .selectFrom('auditEvent')
          .select('id')
          .where('targetId', '=', a.id)
          .where('action', '=', 'album.remove')
          .execute()
      ).length,
    }));
    expect(after).toEqual({ tombstones: 3, cover: null, removes: 3 });
  });

  it('a purged photo leaves the album and its cover', async () => {
    const owner = await newFamily().person('owner');
    const a = await album(owner);
    const p = await seed(owner);
    const q = await seed(owner);
    await owner.post(`/albums/${a.id}/assets`, { ids: [p.id, q.id] }).expect(200);
    await owner.patch(`/albums/${a.id}`, { coverAssetId: p.id }).expect(200);
    await owner.post('/assets/delete', { ids: [p.id] }).expect(200);
    await owner.post('/trash/purge', { ids: [p.id] }).expect(200);
    const left = await rows(owner, async (trx) => ({
      links: await trx
        .selectFrom('albumAsset')
        .select('assetId')
        .where('albumId', '=', a.id)
        .execute(),
      cover: (
        await trx
          .selectFrom('album')
          .select('coverAssetId')
          .where('id', '=', a.id)
          .executeTakeFirst()
      )?.coverAssetId,
    }));
    expect(left).toEqual({ links: [{ assetId: q.id }], cover: null });
  });

  it('a private album takes photos only from its author', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author, { visibility: 'private' });
    const theirs = await seed(other);
    const res = await other.post(`/albums/${a.id}/assets`, { ids: [theirs.id] }).expect(404);
    expect(res.body).toEqual({ code: 'ALBUM_NOT_FOUND', params: {} });
    const own = await seed(author, { visibility: 'private' });
    const added = await author
      .post(`/albums/${a.id}/assets`, { ids: [own.id, theirs.id], share: true })
      .expect(200);
    expect(added.body).toEqual({ added: 2, alreadyThere: 0, shared: [] });
  });
});

describe('neighbours in an album', () => {
  const near = async (who: Person, albumId: string, assetId: string) =>
    (await who.get(`/albums/${albumId}/assets/${assetId}/neighbors`).expect(200)).body as {
      previous: string | null;
      next: string | null;
      canRemove: boolean;
      isCover: boolean;
    };

  it("walk the album's order, skipping what the caller can't see", async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const d1 = await seed(author, { takenAtLocal: at(1) });
    const d2 = await seed(author, { takenAtLocal: at(2), visibility: 'private' });
    const d3 = await seed(author, { takenAtLocal: at(3) });
    const outside = await seed(author, { takenAtLocal: at(2) });
    for (const { id } of [d3, d1, d2]) await link(author, a.id, id);
    expect(await near(author, a.id, d2.id)).toMatchObject({ previous: d1.id, next: d3.id });
    expect(await near(author, a.id, d1.id)).toMatchObject({ previous: null, next: d2.id });
    expect(await near(other, a.id, d1.id)).toMatchObject({ previous: null, next: d3.id });
    expect(await near(other, a.id, d3.id)).toMatchObject({ previous: d1.id, next: null });
    expect(outside.id).toBeTruthy();
  });

  it('say whether the caller may remove it and whether it is the cover', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const p = await seed(author);
    await author.post(`/albums/${a.id}/assets`, { ids: [p.id] }).expect(200);
    await author.patch(`/albums/${a.id}`, { coverAssetId: p.id }).expect(200);
    expect(await near(author, a.id, p.id)).toMatchObject({ canRemove: true, isCover: true });
    expect(await near(other, a.id, p.id)).toMatchObject({ canRemove: false, isCover: true });
  });

  it('a photo not in the album, or trashed, is NOT_FOUND; a hidden album ALBUM_NOT_FOUND', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const other = await f.person('member');
    const a = await album(author);
    const inside = await seed(author);
    const outside = await seed(author);
    await author.post(`/albums/${a.id}/assets`, { ids: [inside.id] }).expect(200);
    const res = await author.get(`/albums/${a.id}/assets/${outside.id}/neighbors`).expect(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', params: {} });
    await author.post('/assets/delete', { ids: [inside.id] }).expect(200);
    await author.get(`/albums/${a.id}/assets/${inside.id}/neighbors`).expect(404);
    await author.get(`/albums/${a.id}/assets/not-a-uuid/neighbors`).expect(404);
    const mine = await album(author, { visibility: 'private' });
    const hidden = await other.get(`/albums/${mine.id}/assets/${inside.id}/neighbors`).expect(404);
    expect(hidden.body).toEqual({ code: 'ALBUM_NOT_FOUND', params: {} });
  });
});
