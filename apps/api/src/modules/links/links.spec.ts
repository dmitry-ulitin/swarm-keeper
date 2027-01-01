import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { publicUrl } from '../identity/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp } from '../identity/testing.js';
import { findLink } from './find-link.js';
import type { GuestPage } from './guest.service.js';
import type { AlbumLink } from './links.service.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link, seedZip, inFamily } = linkKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
});
afterAll(() => app.close());

const path = (albumId: string) => `/albums/${albumId}/link`;

const open = async (who: Person, albumId: string) =>
  (await who.post(path(albumId)).expect(201)).body as AlbumLink;

const read = async (who: Person, albumId: string) =>
  (await who.get(path(albumId)).expect(200)).body as AlbumLink;

/** A request of somebody without a session. */
const guest = (path: string) =>
  request(app.getHttpServer()).get(path).set('x-forwarded-for', clientIp());

const friendsSee = async (secret: string) => {
  const { items } = (await guest(`/links/${secret}/items`).expect(200)).body as GuestPage;
  return items.map((item) => item.id);
};

const secretOf = (answer: AlbumLink) => answer.url!.split('/s/')[1]!;

const audits = (who: Person, albumId: string) =>
  inFamily(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['actorId', 'action', 'params', 'targetType', 'targetId'])
      .where('targetId', '=', albumId)
      .where('action', 'like', 'album.link-%')
      .orderBy('id')
      .execute(),
  );

const asViewer = (who: Person) =>
  db
    .updateTable('member')
    .set({ role: 'viewer' })
    .where('organizationId', '=', who.ctx.familyId)
    .where('userId', '=', who.ctx.userId)
    .execute();

const parked = async (who: Person) =>
  (
    await inFamily(who, (trx) =>
      trx
        .selectFrom('orphanObject')
        .select('storageKey')
        .where('familyId', '=', who.ctx.familyId)
        .execute(),
    )
  ).map((row) => row.storageKey);

describe('the link of an album', () => {
  it('author, admin and owner open a family album; a member and a viewer do not', async () => {
    const f = newFamily();
    const author = await f.person('member');
    for (const who of [author, await f.person('admin'), await f.person('owner')]) {
      const { id } = await album(author);
      const opened = await open(who, id);
      expect(opened.url).toBe(`${publicUrl()}/s/${secretOf(opened)}`);
      expect(opened).toMatchObject({ openedBy: expect.any(String), hidden: 0 });
      expect(new Date(opened.openedAt).toISOString()).toBe(opened.openedAt);
      expect(await findLink(db, secretOf(opened))).toMatchObject({ albumId: id });
      expect(await read(who, id)).toEqual(opened);
    }
    const { id } = await album(author);
    for (const who of [await f.person('member'), await f.person('viewer')]) {
      for (const res of [
        await who.post(path(id)).expect(403),
        await who.post(`${path(id)}/replace`).expect(403),
        await who.get(path(id)).expect(403),
        await who.del(path(id)).expect(403),
      ]) {
        expect(res.body).toEqual({ code: 'FORBIDDEN', params: {} });
      }
    }
  });

  it('only the author opens a private album', async () => {
    const f = newFamily();
    const author = await f.person('member');
    const admin = await f.person('admin');
    const { id } = await album(author, { visibility: 'private' });
    const res = await admin.post(path(id)).expect(404);
    expect(res.body).toEqual({ code: 'ALBUM_NOT_FOUND', params: {} });
    await open(author, id);
    await admin.get(path(id)).expect(404);
    await admin.del(path(id)).expect(404);
    expect((await read(author, id)).url).not.toBeNull();
  });

  it('is LINK_NOT_FOUND while not open; closing it then does nothing', async () => {
    const author = await newFamily().person();
    const { id } = await album(author);
    const res = await author.get(path(id)).expect(404);
    expect(res.body).toEqual({ code: 'LINK_NOT_FOUND', params: {} });
    await author.del(path(id)).expect(204);
    expect(await audits(author, id)).toEqual([]);
  });

  it('gives both who open at once one link', async () => {
    const f = newFamily();
    const author = await f.person();
    const admin = await f.person('admin');
    const { id } = await album(author);
    const [a, b] = await Promise.all([open(author, id), open(admin, id)]);
    expect(a.url).toBe(b.url);
    expect((await open(author, id)).url).toBe(a.url);
    expect(await audits(author, id)).toHaveLength(1);
  });

  it('replacing makes the old secret unknown', async () => {
    const f = newFamily();
    const author = await f.person();
    const admin = await f.person('admin');
    const { id } = await album(author);
    const first = await open(author, id);
    await seedZip(author, id, { storageKey: `test/zip-${id}` });
    const second = (await admin.post(`${path(id)}/replace`).expect(200)).body as AlbumLink;
    expect(await findLink(db, secretOf(first))).toBeNull();
    expect(await findLink(db, secretOf(second))).toMatchObject({ albumId: id });
    expect(second.openedBy).not.toBe(first.openedBy);
    expect(second.openedAt > first.openedAt).toBe(true);
    expect(await parked(author)).toContain(`test/zip-${id}`);
  });

  it('does not open what was closed meanwhile', async () => {
    const author = await newFamily().person();
    const { id } = await album(author);
    const opened = await open(author, id);
    await author.del(path(id)).expect(204);
    expect(await findLink(db, secretOf(opened))).toBeNull();
    const res = await author.post(`${path(id)}/replace`).expect(404);
    expect(res.body).toEqual({ code: 'LINK_NOT_FOUND', params: {} });
    await author.get(path(id)).expect(404);
  });

  it('an author who became a viewer closes the link, and cannot read, open or replace it', async () => {
    const author = await newFamily().person();
    const { id } = await album(author);
    const opened = await open(author, id);
    await asViewer(author);
    expect(await read(author, id)).toMatchObject({ url: null, openedAt: opened.openedAt });
    await author.post(path(id)).expect(403);
    await author.post(`${path(id)}/replace`).expect(403);
    expect((await author.get(`/albums/${id}`).expect(200)).body).toMatchObject({
      canOpenLink: false,
      canCloseLink: true,
    });
    await author.del(path(id)).expect(204);
    expect(await findLink(db, secretOf(opened))).toBeNull();
  });

  it('says to everyone who sees the album that it is open', async () => {
    const f = newFamily();
    const author = await f.person();
    const viewer = await f.person('viewer');
    const created = await album(author);
    expect(created).toMatchObject({ linkOpen: false, canOpenLink: true, canCloseLink: true });
    const before = await updatedAt(author, created.id);
    const opened = await open(author, created.id);
    expect(await updatedAt(author, created.id)).toBeGreaterThan(before);
    const one = (await viewer.get(`/albums/${created.id}`).expect(200)).body as object;
    expect(one).toMatchObject({ linkOpen: true, canOpenLink: false, canCloseLink: false });
    const list = (await viewer.get('/albums').expect(200)).body as { albums: object[] };
    expect(list.albums).toMatchObject([{ id: created.id, linkOpen: true }]);
    expect(JSON.stringify([one, list])).not.toContain(secretOf(opened));
    await author.del(path(created.id)).expect(204);
    expect((await viewer.get(`/albums/${created.id}`).expect(200)).body).toMatchObject({
      linkOpen: false,
    });
  });

  it("tells an admin nothing of others' private photos", async () => {
    const f = newFamily();
    const author = await f.person();
    const admin = await f.person('admin');
    const { id } = await album(author);
    for (const visibility of ['private', 'private', 'family'] as const) {
      await link(author, id, (await seed(author, { visibility })).id);
    }
    expect((await open(admin, id)).hidden).toBe(0);
    expect((await read(author, id)).hidden).toBe(2);
  });

  it("counts relatives' photos in a private album", async () => {
    const f = newFamily();
    const author = await f.person();
    const relative = await f.person();
    const { id } = await album(author, { visibility: 'private' });
    for (const o of [{ visibility: 'private' }, { visibility: 'family' }] as const) {
      await link(author, id, (await seed(author, o)).id);
    }
    await link(author, id, (await seed(relative)).id);
    await link(author, id, (await seed(relative, { kind: 'video' })).id);
    await link(author, id, (await seed(relative, { deleted: true })).id);
    await link(author, id, (await seed(relative, { kind: 'document' })).id);
    expect((await open(author, id)).hidden).toBe(2);
  });

  it('audits without the secret', async () => {
    const f = newFamily();
    const author = await f.person();
    const admin = await f.person('admin');
    const { id } = await album(author);
    const first = await open(author, id);
    const second = (await admin.post(`${path(id)}/replace`).expect(200)).body as AlbumLink;
    await author.del(path(id)).expect(204);
    const rows = await audits(author, id);
    const event = (who: Person, action: string) => ({
      ...{ actorId: who.ctx.userId, action, targetType: 'album', targetId: id },
    });
    expect(rows).toMatchObject([
      event(author, 'album.link-open'),
      event(admin, 'album.link-replace'),
      event(author, 'album.link-close'),
    ]);
    for (const row of rows) expect(row.params ?? {}).toEqual({});
    for (const secret of [secretOf(first), secretOf(second)]) {
      expect(JSON.stringify(rows)).not.toContain(secret);
    }
  });

  it('is closed with its album', async () => {
    const author = await newFamily().person();
    const { id } = await album(author);
    const opened = await open(author, id);
    await seedZip(author, id, { storageKey: `test/zip-${id}` });
    await author.del(`/albums/${id}`).expect(204);
    expect(await findLink(db, secretOf(opened))).toBeNull();
    expect(await parked(author)).toContain(`test/zip-${id}`);
  });

  it("another family's album is not found", async () => {
    const author = await newFamily().person();
    const stranger = await newFamily().person('owner');
    const { id } = await album(author);
    const opened = await open(author, id);
    for (const res of [
      await stranger.get(path(id)).expect(404),
      await stranger.post(path(id)).expect(404),
      await stranger.post(`${path(id)}/replace`).expect(404),
      await stranger.del(path(id)).expect(404),
    ]) {
      expect(res.body).toEqual({ code: 'ALBUM_NOT_FOUND', params: {} });
    }
    expect((await read(author, id)).url).toBe(opened.url);
  });

  it('is closed when a family album is made private', async () => {
    const author = await newFamily().person();
    const { id } = await album(author);
    const hidden = await seed(author, { visibility: 'private' });
    const shown = await seed(author);
    for (const asset of [hidden, shown]) await link(author, id, asset.id);
    const before = secretOf(await open(author, id));
    await seedZip(author, id, { storageKey: `test/zip-${id}` });
    expect(await friendsSee(before)).toEqual([shown.id]);

    const made = await author.patch(`/albums/${id}`, { visibility: 'private' }).expect(200);
    expect(made.body).toMatchObject({ visibility: 'private', linkOpen: false });
    for (const path of ['', '/items', `/items/${shown.id}`, `/items/${hidden.id}/file`]) {
      const res = await guest(`/links/${before}${path}`).expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', params: {} });
    }
    expect(await parked(author)).toEqual([`test/zip-${id}`]);
    expect(await audits(author, id)).toMatchObject([
      { action: 'album.link-open' },
      { action: 'album.link-close', actorId: author.ctx.userId, targetType: 'album', params: {} },
    ]);

    // Opened again, knowingly: as any private album.
    const again = await open(author, id);
    expect(again.hidden).toBe(0);
    expect(secretOf(again)).not.toBe(before);
    expect((await friendsSee(secretOf(again))).sort()).toEqual([hidden.id, shown.id].sort());
  });

  it('stays open when a private album becomes a family one', async () => {
    const author = await newFamily().person();
    const { id } = await album(author, { visibility: 'private' });
    await link(author, id, (await seed(author, { visibility: 'private' })).id);
    const opened = await open(author, id);
    expect(opened.hidden).toBe(0);
    await author.patch(`/albums/${id}`, { visibility: 'family' }).expect(200);
    expect(await read(author, id)).toMatchObject({ url: opened.url, hidden: 1 });
  });

  it.each([
    ['renamed', 'family', { title: 'Lake' }],
    ['renamed while private', 'private', { title: 'Lake' }],
    ['made private again', 'private', { visibility: 'private' }],
    ['made a family one again', 'family', { visibility: 'family' }],
  ] as const)('stays open when the album is %s', async (_, visibility, patch) => {
    const author = await newFamily().person();
    const { id } = await album(author, { visibility });
    const opened = await open(author, id);
    await author.patch(`/albums/${id}`, patch).expect(200);
    expect((await read(author, id)).url).toBe(opened.url);
    expect(await audits(author, id)).toHaveLength(1);
  });

  it('stays open when the album cannot be made private', async () => {
    const f = newFamily();
    const author = await f.person();
    const relative = await f.person();
    const { id } = await album(author);
    await link(relative, id, (await seed(relative)).id);
    const opened = await open(author, id);
    await author.patch(`/albums/${id}`, { visibility: 'private' }).expect(409);
    expect((await read(author, id)).url).toBe(opened.url);
  });
});

const updatedAt = async (who: Person, albumId: string) =>
  (
    await inFamily(who, (trx) =>
      trx
        .selectFrom('album')
        .select('updatedAt')
        .where('id', '=', albumId)
        .executeTakeFirstOrThrow(),
    )
  ).updatedAt.getTime();
