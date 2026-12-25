import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { albumKit } from '../albums/testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { type ExportBody, exportRow, startExportsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, album, link } = albumKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
});
afterAll(() => app.close());

const GiB = 2 ** 30;

const jobs = (exportId: string) =>
  sql<{ name: string }>`select name from pgboss.job where data->>'exportId' = ${exportId}`
    .execute(db)
    .then((r) => r.rows.map((row) => row.name));

const create = (who: Person, body: object) => who.post('/exports', body);

describe('POST /exports/estimate', () => {
  it("estimates what the caller sees: own private and family files, not another member's private one", async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const mine = await seed(me, { visibility: 'private', size: 100 });
    const shared = await seed(other, { size: 20 });
    const hidden = await seed(other, { visibility: 'private', size: 5 });
    const res = await me
      .post('/exports/estimate', { assetIds: [mine.id, shared.id, hidden.id] })
      .expect(200);
    expect(res.body).toEqual({ items: 2, bytes: 120 });
  });

  it('estimates a whole album through visibility', async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const trip = await album(other);
    await link(other, trip.id, (await seed(other, { size: 7 })).id);
    await link(other, trip.id, (await seed(other, { visibility: 'private', size: 9 })).id);
    await link(other, trip.id, (await seed(me, { size: 3 })).id);
    const res = await me.post('/exports/estimate', { albumId: trip.id }).expect(200);
    expect(res.body).toEqual({ items: 2, bytes: 10 });
  });

  it('an album the caller cannot see is 404', async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const secret = await album(other, { visibility: 'private' });
    const res = await me.post('/exports/estimate', { albumId: secret.id }).expect(404);
    expect(res.body.code).toBe('ALBUM_NOT_FOUND');
  });

  it('refuses more than 5000 items or 50 GiB with EXPORT_TOO_LARGE and its params', async () => {
    const f = newFamily();
    const me = await f.person();
    const big = await seed(me, { size: 51 * GiB });
    const res = await me.post('/exports/estimate', { assetIds: [big.id] }).expect(422);
    expect(res.body).toEqual({
      code: 'EXPORT_TOO_LARGE',
      params: { maxItems: 5000, maxBytes: 50 * GiB },
    });
    // 5000 ids (~195 kB of JSON) reach the service; one more says how many are allowed.
    const ids = Array.from({ length: 5000 }, () => crypto.randomUUID());
    const most = await me.post('/exports/estimate', { assetIds: ids }).expect(422);
    expect(most.body.code).toBe('EXPORT_EMPTY');
    const more = [...ids, crypto.randomUUID()];
    const tooMany = { code: 'EXPORT_TOO_LARGE', params: { maxItems: 5000, maxBytes: 50 * GiB } };
    const estimated = await me.post('/exports/estimate', { assetIds: more }).expect(422);
    expect(estimated.body).toEqual(tooMany);
    const created = await create(me, { assetIds: more, format: 'original' }).expect(422);
    expect(created.body).toEqual(tooMany);
    // The same photo named twice counts once; nothing named is still a malformed request.
    const twice = await me.post('/exports/estimate', { assetIds: [...ids, ids[0]] }).expect(422);
    expect(twice.body.code).toBe('EXPORT_EMPTY');
    const none = await me.post('/exports/estimate', { assetIds: [] }).expect(400);
    expect(none.body.code).toBe('INVALID_REQUEST');
  });

  it('refuses a set the caller sees nothing of with EXPORT_EMPTY', async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const hidden = await seed(other, { visibility: 'private' });
    const trashed = await seed(me, { deleted: true });
    const res = await me
      .post('/exports/estimate', { assetIds: [hidden.id, trashed.id] })
      .expect(422);
    expect(res.body.code).toBe('EXPORT_EMPTY');
  });

  it('refuses a body with both or neither target', async () => {
    const f = newFamily();
    const me = await f.person();
    await me.post('/exports/estimate', {}).expect(400);
    await me
      .post('/exports/estimate', { assetIds: [crypto.randomUUID()], albumId: crypto.randomUUID() })
      .expect(400);
    await me.post('/exports/estimate', { assetIds: ['nope'] }).expect(400);
  });
});

describe('POST /exports', () => {
  it('creates a queued export with the resolved ids, the name and one job on the small lane', async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const a = await seed(me, { takenAtLocal: '2020-01-02T10:00:00' });
    const b = await seed(me, { takenAtLocal: '2019-01-02T10:00:00' });
    const hidden = await seed(other, { visibility: 'private' });
    const res = await create(me, { assetIds: [a.id, b.id, hidden.id], format: 'jpeg' }).expect(201);
    const body = res.body as ExportBody;
    expect(body).toMatchObject({
      kind: 'selection',
      format: 'jpeg',
      status: 'queued',
      done: 0,
      total: 2,
      skipped: 0,
      keptOriginal: 0,
      size: null,
      error: null,
      readyAt: null,
      expiresAt: null,
    });
    const row = await exportRow(app, me.ctx, body.id);
    expect(row?.assetIds).toEqual([b.id, a.id]);
    expect(row?.userId).toBe(me.ctx.userId);
    expect(await jobs(body.id)).toEqual(['export.build']);
  });

  it('a large set goes to export.build-large', async () => {
    const f = newFamily();
    const me = await f.person();
    const ids: string[] = [];
    for (let i = 0; i < 201; i++) ids.push((await seed(me)).id);
    const res = await create(me, { assetIds: ids, format: 'original' }).expect(201);
    expect(await jobs(res.body.id)).toEqual(['export.build-large']);
    const heavy = await seed(me, { size: 3 * GiB });
    const res2 = await create(me, { assetIds: [heavy.id], format: 'original' }).expect(201);
    expect(await jobs(res2.body.id)).toEqual(['export.build-large']);
  });

  it('names an album export after the album and a selection after the day', async () => {
    const f = newFamily();
    const me = await f.person();
    const trip = await album(me, { title: 'Лето/2024' });
    await link(me, trip.id, (await seed(me)).id);
    const byAlbum = await create(me, { albumId: trip.id, format: 'original' }).expect(201);
    expect(byAlbum.body).toMatchObject({ kind: 'album', name: 'Лето_2024.zip' });
    expect((await exportRow(app, me.ctx, byAlbum.body.id))?.albumId).toBe(trip.id);
    const bySelection = await create(me, {
      assetIds: [(await seed(me)).id],
      format: 'original',
    }).expect(201);
    expect(bySelection.body.name).toMatch(/^photos-\d{4}-\d{2}-\d{2}\.zip$/);
  });

  it('a fourth active export is EXPORT_BUSY', async () => {
    const f = newFamily();
    const me = await f.person();
    const id = (await seed(me)).id;
    for (let i = 0; i < 3; i++)
      await create(me, { assetIds: [id], format: 'original' }).expect(201);
    const res = await create(me, { assetIds: [id], format: 'original' }).expect(429);
    expect(res.body.code).toBe('EXPORT_BUSY');
  });

  it('refuses an unknown format', async () => {
    const f = newFamily();
    const me = await f.person();
    await create(me, { assetIds: [(await seed(me)).id], format: 'png' }).expect(400);
  });

  it('a viewer may estimate and create', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const viewer = await f.person('viewer');
    const id = (await seed(owner)).id;
    await viewer.post('/exports/estimate', { assetIds: [id] }).expect(200);
    await create(viewer, { assetIds: [id], format: 'original' }).expect(201);
  });
});

describe('reading and deleting exports', () => {
  it("lists only the caller's exports, newest first", async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const id = (await seed(me)).id;
    const first = (await create(me, { assetIds: [id], format: 'original' }).expect(201)).body;
    const second = (await create(me, { assetIds: [id], format: 'jpeg' }).expect(201)).body;
    await create(other, { assetIds: [id], format: 'original' }).expect(201);
    const res = await me.get('/exports').expect(200);
    expect((res.body.items as ExportBody[]).map((e) => e.id)).toEqual([second.id, first.id]);
  });

  it('another member, even the owner, gets 404 on get, file and delete', async () => {
    const f = newFamily();
    const me = await f.person();
    const owner = await f.person('owner');
    const id = (await seed(me, { visibility: 'private' })).id;
    const mine = (await create(me, { assetIds: [id], format: 'original' }).expect(201)).body;
    for (const res of [
      await owner.get(`/exports/${mine.id}`),
      await owner.get(`/exports/${mine.id}/file`),
      await owner.del(`/exports/${mine.id}`),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('EXPORT_NOT_FOUND');
    }
    expect((await owner.get('/exports').expect(200)).body.items).toEqual([]);
    expect((await exportRow(app, me.ctx, mine.id))?.status).toBe('queued');
    await me.get(`/exports/${crypto.randomUUID()}`).expect(404);
    await me.get('/exports/not-a-uuid').expect(404);
  });

  it('file is EXPORT_NOT_READY until ready, then a 302 with an attachment disposition', async () => {
    const f = newFamily();
    const me = await f.person();
    const trip = await album(me, { title: 'Дача' });
    await link(me, trip.id, (await seed(me)).id);
    const made = (await create(me, { albumId: trip.id, format: 'original' }).expect(201)).body;
    const res = await me.get(`/exports/${made.id}/file`).expect(409);
    expect(res.body.code).toBe('EXPORT_NOT_READY');

    const key = `exports/${me.ctx.familyId}/${made.id}.zip`;
    await app
      .get<BlobStorage>(BLOB_STORAGE)
      .put(key, new Uint8Array([80, 75, 5, 6]), 'application/zip');
    await app.get(FamilyDb).run(me.ctx, (trx) =>
      trx
        .updateTable('export')
        .set({
          status: 'ready',
          storageKey: key,
          size: 4,
          readyAt: new Date(),
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        })
        .where('id', '=', made.id)
        .execute(),
    );
    const ready = await me.get(`/exports/${made.id}/file`).expect(302);
    const location = new URL(ready.headers['location'] as string);
    expect(decodeURIComponent(location.search)).toContain('attachment');
    expect(decodeURIComponent(location.search)).toContain('.zip');
    const got = (await me.get(`/exports/${made.id}`).expect(200)).body as ExportBody;
    expect(got).toMatchObject({ status: 'ready', size: 4 });
    expect(got.expiresAt).not.toBeNull();
  });

  it('delete cancels a queued export and removes a ready one, parking its object', async () => {
    const f = newFamily();
    const me = await f.person();
    const id = (await seed(me)).id;
    const queued = (await create(me, { assetIds: [id], format: 'original' }).expect(201)).body;
    await me.del(`/exports/${queued.id}`).expect(204);
    expect((await exportRow(app, me.ctx, queued.id))?.status).toBe('cancelled');

    const ready = (await create(me, { assetIds: [id], format: 'original' }).expect(201)).body;
    const key = `exports/${me.ctx.familyId}/${ready.id}.zip`;
    await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx
          .updateTable('export')
          .set({ status: 'ready', storageKey: key, size: 4 })
          .where('id', '=', ready.id)
          .execute(),
      );
    await me.del(`/exports/${ready.id}`).expect(204);
    expect(await exportRow(app, me.ctx, ready.id)).toBeUndefined();
    const parked = await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx.selectFrom('orphanObject').select('storageKey').where('storageKey', '=', key).execute(),
      );
    expect(parked).toHaveLength(1);
    await me.get(`/exports/${ready.id}`).expect(404);
  });
});
