import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Seed } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { findLink } from './find-link.js';
import { guestAssets } from './guest-assets.js';
import { type GuestAlbum, type GuestPage, GuestService, type GuestView } from './guest.service.js';
import { type Person, linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, joined, album, link, openLink, seedZip, inFamily } = linkKit(() => ({
  app,
  db,
  auth,
}));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
});
afterAll(() => app.close());

/** A request of somebody without a session. */
const guest = (path: string) =>
  request(app.getHttpServer()).get(path).set('x-forwarded-for', clientIp());

const base = (secret: string) => `/links/${secret}`;

const sharedAlbum = async (secret: string) =>
  (await guest(base(secret)).expect(200)).body as GuestAlbum;

const sharedItems = async (secret: string, query = '') =>
  (await guest(`${base(secret)}/items${query}`).expect(200)).body as GuestPage;

const sharedItem = async (secret: string, id: string) =>
  (await guest(`${base(secret)}/items/${id}`).expect(200)).body as GuestView;

const ids = (page: GuestPage) => page.items.map((item) => item.id);

const PICTURES = ['thumb', 'preview', 'video', 'file'] as const;
const itemRoutes = (secret: string, id: string) =>
  ['', ...PICTURES.map((p) => `/${p}`)].map((tail) => `${base(secret)}/items/${id}${tail}`);
const allRoutes = (secret: string, id: string) => [
  base(secret),
  `${base(secret)}/items`,
  ...itemRoutes(secret, id),
];

const NOT_FOUND = { code: 'NOT_FOUND', params: {} };

/** Every one of these answers with the one 404 a guest gets. */
async function notFound(paths: string[]) {
  for (const path of paths) {
    const res = await guest(path);
    expect({ path, status: res.status, body: res.body }).toEqual({
      path,
      status: 404,
      body: NOT_FOUND,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  }
}

/** Seeds an asset and adds it to the album. */
async function add(who: Person, albumId: string, o: Seed = {}) {
  const asset = await seed(who, o);
  await link(who, albumId, asset.id);
  return asset;
}

/** An author, their family album and its open link. */
async function opened(visibility: 'family' | 'private' = 'family') {
  const family = newFamily();
  const author = await family.person();
  const { id: albumId } = await album(author, { title: 'Baikal', visibility });
  const secret = await openLink(author, albumId);
  return { family, author, albumId, secret };
}

const memberId = async (who: Person) =>
  (
    await db
      .selectFrom('member')
      .select('id')
      .where('organizationId', '=', who.ctx.familyId)
      .where('userId', '=', who.ctx.userId)
      .executeTakeFirstOrThrow()
  ).id;

/** Waits until somebody waits for a lock on the links. */
const untilBlocked = () =>
  vi.waitFor(
    async () => {
      const { rows } = await sql`select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query like '%"album_link"%'`.execute(db);
      expect(rows).toHaveLength(1);
    },
    { timeout: 3000 },
  );

const setCover = (who: Person, albumId: string, assetId: string) =>
  who.patch(`/albums/${albumId}`, { coverAssetId: assetId }).expect(200);

/** A 720p rendition for a seeded video, as the worker leaves it. */
const rendition = (who: Person, blobId: string) =>
  inFamily(who, (trx) =>
    trx
      .insertInto('blobDerivative')
      .values({
        ...{ familyId: who.ctx.familyId, blobId, kind: 'video_720' },
        ...{ storageKey: `test/${blobId}/video`, mime: 'video/mp4', size: 1 },
        ...{ width: 1280, height: 720 },
      })
      .execute(),
  );

describe('an album for guests', () => {
  it('shows an album to somebody without a session', async () => {
    const { author, albumId, secret } = await opened();
    expect(await sharedAlbum(secret)).toEqual({
      ...{ title: 'Baikal', count: 0, firstDay: null, lastDay: null },
      ...{ cover: null, tooLarge: false },
    });
    await add(author, albumId, { takenAtLocal: '2026-07-09T23:59:59' });
    const second = await add(author, albumId, { takenAtLocal: '2026-07-03T00:00:01' });
    await add(author, albumId, { takenAtLocal: null, createdAt: '2020-01-01T00:00:00Z' });
    await setCover(author, albumId, second.id);
    expect(await sharedAlbum(secret)).toEqual({
      ...{ title: 'Baikal', count: 3, firstDay: '2026-07-03', lastDay: '2026-07-09' },
      ...{ cover: { id: second.id, pictureVersion: 0 }, tooLarge: false },
    });
  });

  it('tells nothing but what is listed', async () => {
    const { author, albumId, secret } = await opened();
    await db
      .updateTable('organization')
      .set({ name: 'Ivanov-Family' })
      .where('id', '=', author.ctx.familyId)
      .execute();
    const { id } = await add(author, albumId, {
      ...{ name: 'SECRET-NAME.jpg', takenAtLocal: '2026-07-03T10:00:00', takenAtOffset: 180 },
      ...{ width: 40, height: 30, camera: { make: 'Acme', model: 'One', lens: null } },
    });
    const about = await sharedAlbum(secret);
    const page = await sharedItems(secret);
    const view = await sharedItem(secret, id);
    const item = {
      ...{ id, kind: 'photo', status: 'ready', mime: 'image/jpeg' },
      ...{ width: 40, height: 30, durationMs: null },
      ...{ takenAt: { local: '2026-07-03T10:00:00.000', offset: 180 } },
      ...{ pictureVersion: 0, video: null },
    };
    expect(Object.keys(about).sort()).toEqual([
      ...['count', 'cover', 'firstDay', 'lastDay', 'title', 'tooLarge'],
    ]);
    expect(page).toEqual({ items: [item], nextCursor: null });
    expect(view).toEqual({ item, previous: null, next: null });
    const everything = JSON.stringify([about, page, view]);
    for (const hidden of ['Ivanov', 'SECRET-NAME', 'Acme', author.name, author.ctx.userId]) {
      expect(everything).not.toContain(hidden);
    }
    expect(everything).not.toContain(author.ctx.familyId);
    expect(everything).not.toContain(albumId);
  });

  it('shows the same to the author, signed in, and to another family', async () => {
    const { family, author, albumId, secret } = await opened();
    const other = await family.person();
    const shown = await add(other, albumId);
    const own = await add(author, albumId, { visibility: 'private' });
    const stranger = await newFamily().person('owner');

    const paths = [base(secret), `${base(secret)}/items`, `${base(secret)}/items/${shown.id}`];
    for (const path of paths) {
      const anonymous = (await guest(path).expect(200)).body;
      for (const who of [author, stranger]) {
        expect((await who.get(path).expect(200)).body).toEqual(anonymous);
      }
    }
    expect(ids(await sharedItems(secret))).toEqual([shown.id]);
    for (const path of itemRoutes(secret, own.id)) {
      const res = await author.get(path).expect(404);
      expect(res.body).toEqual(NOT_FOUND);
    }
  });

  it('shows of a private album only what is its author’s own', async () => {
    const { family, author, albumId, secret } = await opened('private');
    const relative = await family.person();
    const own = await add(author, albumId, { visibility: 'private' });
    const theirs = await add(author, albumId);
    await inFamily(author, (trx) =>
      trx
        .updateTable('asset')
        .set({ ownerId: relative.ctx.userId })
        .where('id', '=', theirs.id)
        .execute(),
    );
    expect(ids(await sharedItems(secret))).toEqual([own.id]);
    await notFound(itemRoutes(secret, theirs.id));
  });

  it('pages oldest first and knows the neighbours', async () => {
    const { author, albumId, secret } = await opened();
    const day = (n: number) => ({ takenAtLocal: `2026-07-0${n}T12:00:00` });
    const a: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) a.push((await add(author, albumId, day(n))).id);
    await add(author, albumId, { ...day(2), visibility: 'private' });
    await add(author, albumId, { ...day(4), deleted: true });

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: GuestPage = await sharedItems(
        secret,
        `?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...ids(page));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(seen).toEqual(a);
    expect(pages).toBe(3);

    expect(await sharedItem(secret, a[0]!)).toMatchObject({ previous: null, next: a[1] });
    expect(await sharedItem(secret, a[2]!)).toMatchObject({ previous: a[1], next: a[3] });
    expect(await sharedItem(secret, a[4]!)).toMatchObject({ previous: a[3], next: null });
  });

  it('answers a bad cursor, limit or size as elsewhere', async () => {
    const { author, albumId, secret } = await opened();
    const { id } = await add(author, albumId);
    for (const [tail, field] of [
      ['/items?cursor=x', 'cursor'],
      ['/items?limit=0', 'limit'],
      [`/items/${id}/thumb?size=100`, 'size'],
    ] as const) {
      const res = await guest(`${base(secret)}${tail}`).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field } });
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('takes the first photo added when the cover is hidden', async () => {
    const { author, albumId, secret } = await opened();
    // Added first, but taken later: the order of adding counts.
    const hidden = await add(author, albumId);
    const first = await add(author, albumId, { takenAtLocal: '2026-07-09T00:00:00' });
    await add(author, albumId, { takenAtLocal: '2026-07-01T00:00:00' });
    await setCover(author, albumId, hidden.id);
    expect((await sharedAlbum(secret)).cover?.id).toBe(hidden.id);
    await inFamily(author, (trx) =>
      trx.updateTable('asset').set({ visibility: 'private' }).where('id', '=', hidden.id).execute(),
    );
    expect((await sharedAlbum(secret)).cover?.id).toBe(first.id);
  });

  it.each([
    ['too short', () => 'x'],
    ['cut short', () => 'a'.repeat(31)],
    ['with a full stop', (secret: string) => `${secret}.`],
    ['of a null byte', () => '%00'],
    ['unknown', () => 'a'.repeat(32)],
  ])('a damaged link (%s) is not found', async (_, damage) => {
    const { author, albumId, secret } = await opened();
    const { id } = await add(author, albumId);
    await notFound(allRoutes(damage(secret), id));
  });

  it('finds nothing else with a good secret', async () => {
    const { author, albumId, secret } = await opened();
    await add(author, albumId);
    const { id: otherAlbum } = await album(author);
    const elsewhere = await add(author, otherAlbum);
    const stranger = await newFamily().person();
    const { id: strangerAlbum } = await album(stranger);
    const foreign = await add(stranger, strangerAlbum);
    const document = await add(author, albumId, { kind: 'document' });
    const { pages } = await joined(author, [{}, {}]);
    await link(author, albumId, pages[0]!.id);
    const hidden = await add(author, albumId, { visibility: 'private' });

    const others = [elsewhere, foreign, document, pages[0]!, hidden].map((asset) => asset.id);
    for (const id of [...others, '00000000-0000-7000-8000-000000000000', 'x', '%00']) {
      await notFound(itemRoutes(secret, id));
    }
  });

  it('is over at once when closed, replaced or deleted', async () => {
    const f = newFamily();
    const author = await f.person();
    const ends = {
      closed: (id: string) => author.del(`/albums/${id}/link`).expect(204),
      replaced: (id: string) => author.post(`/albums/${id}/link/replace`).expect(200),
      deleted: (id: string) => author.del(`/albums/${id}`).expect(204),
    };
    for (const end of Object.values(ends)) {
      const { id: albumId } = await album(author);
      const { id } = await add(author, albumId);
      const secret = await openLink(author, albumId);
      await sharedItem(secret, id);
      await end(albumId);
      await notFound(allRoutes(secret, id));
    }
  });

  it('shows nothing of a hidden album', async () => {
    const { author, albumId, secret } = await opened('private');
    const { id } = await add(author, albumId);
    await inFamily(author, (trx) =>
      trx
        .updateTable('album')
        .set({ hiddenWithMemberAt: new Date() })
        .where('id', '=', albumId)
        .execute(),
    );
    await notFound(allRoutes(secret, id));
  });

  it.each([
    ['leaves', (who: Person) => who.post('/family/leave')],
    [
      'is removed',
      async (who: Person, admin: Person) => admin.del(`/family/members/${await memberId(who)}`),
    ],
  ])('a private album is over when its author %s, a family one stays', async (_, go) => {
    const { family, author, albumId, secret } = await opened('private');
    const admin = await family.person('admin');
    const own = await add(author, albumId, { visibility: 'private' });
    const shown = await add(author, albumId);
    const zip = `${base(secret)}/zip/${await seedZip(author, albumId)}`;
    const { id: ours } = await album(author, { title: 'Ours' });
    await link(author, ours, shown.id);
    const open = await openLink(author, ours);
    expect((await sharedAlbum(secret)).count).toBe(2);
    await guest(zip).expect(200);

    expect((await go(author, admin)).status).toBe(200);

    for (const { id } of [own, shown]) await notFound(allRoutes(secret, id));
    await notFound([zip, `${zip}/file`]);
    const res = await request(app.getHttpServer())
      .post(`${base(secret)}/zip`)
      .set('x-forwarded-for', clientIp())
      .expect(404);
    expect(res.body).toEqual(NOT_FOUND);
    // Closed for good, not only hidden with the album.
    expect(await findLink(db, secret)).toBeNull();

    expect(await sharedAlbum(open)).toMatchObject({ title: 'Ours', count: 1 });
    expect(ids(await sharedItems(open))).toEqual([shown.id]);
    await guest(`${base(open)}/items/${shown.id}/file`).expect(302);
  });

  it('an album made private while a friend reads it waits for the answer', async () => {
    const { author, albumId, secret } = await opened();
    const shown = await add(author, albumId);
    await add(author, albumId, { visibility: 'private' });
    let change: Promise<{ status: number }> | undefined;
    const seen = await app.get(GuestService).shared(secret, async ({ trx }) => {
      change = author
        .patch(`/albums/${albumId}`, { visibility: 'private' })
        .then((res) => ({ status: res.status }));
      await untilBlocked();
      const rows = await guestAssets(trx, albumId).select('asset.id').execute();
      return rows.map((row) => row.id);
    });
    expect(seen).toEqual([shown.id]);
    expect(await change).toEqual({ status: 200 });
    await notFound(allRoutes(secret, shown.id));
  });

  it('a friend does not wait for another who reads', async () => {
    const { author, albumId, secret } = await opened();
    const { id } = await add(author, albumId);
    const both = await app
      .get(GuestService)
      .shared(secret, async () => ids(await sharedItems(secret)));
    expect(both).toEqual([id]);
  });

  it('a friend who comes while the album is made private finds nothing', async () => {
    const { author, albumId, secret } = await opened();
    await add(author, albumId, { visibility: 'private' });
    let answer: Promise<{ status: number; body: unknown }> | undefined;
    await inFamily(author, async (trx) => {
      await trx
        .updateTable('album')
        .set({ visibility: 'private' })
        .where('id', '=', albumId)
        .execute();
      await trx.deleteFrom('albumLink').where('albumId', '=', albumId).execute();
      answer = guest(`${base(secret)}/items`).then(({ status, body }) => ({ status, body }));
      await untilBlocked();
    });
    expect(await answer).toEqual({ status: 404, body: NOT_FOUND });
  });

  it('gives the picture as it is shown, under its own name', async () => {
    const { author, albumId, secret } = await opened();
    const storage = app.get<BlobStorage>(BLOB_STORAGE);
    const put = async (blobId: string, bytes: string) => {
      const { storageKey } = await inFamily(author, (trx) =>
        trx
          .selectFrom('blob')
          .select('storageKey')
          .where('id', '=', blobId)
          .executeTakeFirstOrThrow(),
      );
      await storage.put(storageKey, Buffer.from(bytes), 'image/heic');
    };
    const heic = { mime: 'image/heic', name: 'IMG_1.heic', width: 40, height: 30 };
    const plain = await add(author, albumId, heic);
    await put(plain.blobId, 'the uploaded bytes');
    const turned = await add(author, albumId, { ...heic, name: 'IMG_2.heic' });
    const copy = await withCopy(app, author.ctx, turned.id);

    const download = async (id: string) => {
      const res = await guest(`${base(secret)}/items/${id}/file`).expect(302);
      const file = await fetch(res.headers['location']!);
      expect(file.status).toBe(200);
      return {
        name: file.headers.get('content-disposition'),
        bytes: Buffer.from(await file.arrayBuffer()),
      };
    };
    const uploaded = await download(plain.id);
    expect(uploaded.name).toContain('attachment; filename="IMG_1.heic"');
    expect(uploaded.bytes.toString()).toBe('the uploaded bytes');
    const shown = await download(turned.id);
    expect(shown.name).toContain('attachment; filename="IMG_2.jpg"');
    const stored = await fetch(await storage.presignGet(copy.keys[0]!, { expiresIn: 60 }));
    expect(shown.bytes).toEqual(Buffer.from(await stored.arrayBuffer()));

    for (const tail of ['thumb', 'thumb?size=512', 'preview']) {
      const res = await guest(`${base(secret)}/items/${turned.id}/${tail}`).expect(302);
      expect((await fetch(res.headers['location']!)).status).toBe(200);
      expect(res.headers['location']).toContain(copy.copyId);
    }
    expect((await sharedItem(secret, turned.id)).item).toMatchObject({
      ...{ mime: 'image/jpeg', width: 30, height: 40, pictureVersion: 1 },
    });
  });

  it('plays the rendition of a video', async () => {
    const { author, albumId, secret } = await opened();
    const video = await add(author, albumId, { kind: 'video', durationMs: 24000 });
    await rendition(author, video.blobId);
    const res = await guest(`${base(secret)}/items/${video.id}/video`).expect(302);
    const url = new URL(res.headers['location']!);
    expect(url.pathname).toContain(`${video.blobId}/video`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(6 * 60 * 60));
    expect(res.headers['cache-control']).toBe('private, max-age=18000');
    expect((await sharedItem(secret, video.id)).item).toMatchObject({
      ...{ kind: 'video', durationMs: 24000, video: { status: 'ready' } },
    });
  });

  it('copes with items that lack things', async () => {
    const { author, albumId, secret } = await opened();
    const bare = await add(author, albumId);
    const failed = await add(author, albumId, { failed: true });
    const waiting = await add(author, albumId, { kind: 'video' });
    const broken = await add(author, albumId, { kind: 'video', videoError: 'CORRUPT_FILE' });
    const fresh = await add(author, albumId);
    await inFamily(author, (trx) =>
      trx.updateTable('asset').set({ status: 'processing' }).where('id', '=', fresh.id).execute(),
    );

    expect((await sharedItem(secret, bare.id)).item).toMatchObject({
      ...{ width: null, height: null, durationMs: null, takenAt: null, video: null },
    });
    const byId = new Map((await sharedItems(secret)).items.map((item) => [item.id, item]));
    expect(byId.get(failed.id)).toMatchObject({ status: 'failed' });
    expect(byId.get(waiting.id)!.video).toEqual({ status: 'processing' });
    expect(byId.get(broken.id)!.video).toEqual({ status: 'failed' });
    expect(byId.get(fresh.id)).toMatchObject({ status: 'processing' });

    const code = async (id: string, tail: string) => {
      const res = await guest(`${base(secret)}/items/${id}/${tail}`).expect(404);
      return (res.body as { code: string }).code;
    };
    expect(await code(bare.id, 'thumb')).toBe('PREVIEW_UNAVAILABLE');
    expect(await code(failed.id, 'preview')).toBe('PREVIEW_UNAVAILABLE');
    expect(await code(fresh.id, 'thumb')).toBe('PREVIEW_NOT_READY');
    expect(await code(waiting.id, 'video')).toBe('VIDEO_NOT_READY');
    expect(await code(broken.id, 'video')).toBe('VIDEO_UNAVAILABLE');
    expect(await code(bare.id, 'video')).toBe('NOT_A_VIDEO');
    for (const { id } of [bare, failed, waiting, broken, fresh]) {
      await guest(`${base(secret)}/items/${id}/file`).expect(302);
    }
  });

  it('lets nobody keep the answers or learn the link', async () => {
    const { author, albumId, secret } = await opened();
    const { id } = await add(author, albumId);
    await withCopy(app, author.ctx, id);
    const item = `${base(secret)}/items/${id}`;
    const cases = [
      [base(secret), 200, 'no-store'],
      [`${base(secret)}/items`, 200, 'no-store'],
      [item, 200, 'no-store'],
      [`${item}/file`, 302, 'private, no-store'],
      [`${item}/thumb`, 302, 'private, max-age=3000'],
      [`${item}/preview`, 302, 'private, max-age=3000'],
      [`${item}/video`, 404, 'no-store'],
    ] as const;
    for (const [path, status, cache] of cases) {
      const res = await guest(path).expect(status);
      expect([path, res.headers['cache-control']]).toEqual([path, cache]);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('says when an album is too large', async () => {
    const { author, albumId, secret } = await opened();
    await add(author, albumId, { size: 25 * 2 ** 30 });
    await add(author, albumId, { size: 25 * 2 ** 30 });
    expect((await sharedAlbum(secret)).tooLarge).toBe(false);
    await add(author, albumId, { size: 1 });
    expect((await sharedAlbum(secret)).tooLarge).toBe(true);

    const many = await opened();
    const { familyId, userId } = many.author.ctx;
    // 5001 tiny photos at once: one by one through `seed` would take a minute.
    await inFamily(many.author, async (trx) => {
      await sql`with b as (
          insert into blob (family_id, sha256, size, mime, storage_key, processing_status)
          select ${familyId}, md5(n::text) || md5(n::text), 1, 'image/jpeg',
            'test/many/' || ${many.albumId} || '/' || n, 'ready'
          from generate_series(1, 5001) n
          returning id
        ), a as (
          insert into asset (family_id, owner_id, blob_id, kind, original_name, status, visibility)
          select ${familyId}, ${userId}, id, 'photo', 'a.jpg', 'ready', 'family' from b
          returning id
        )
        insert into album_asset (family_id, album_id, asset_id)
        select ${familyId}, ${many.albumId}, id from a`.execute(trx);
    });
    expect(await sharedAlbum(many.secret)).toMatchObject({ count: 5001, tooLarge: true });
  });
});
