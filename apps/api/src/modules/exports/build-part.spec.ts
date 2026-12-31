import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { startArchiveExport } from './archive-exports.service.js';
import { BuildPart } from './build-part.js';
import { type ExportBody, exportRow, startExportsApp, storedKit, zipEntries } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const kit = peopleKit(() => ({ app, db, auth }));
const { newFamily } = kit;
const stored = storedKit(() => app, kit.seed);

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const FIRST = { retryCount: 0, retryLimit: 2 };
const LAST = { retryCount: 2, retryLimit: 2 };
/** As large as the plan thinks a file is: two of them never share a part. */
const HUGE = 6 * 2 ** 30;
const DAY = 86_400_000;

const ask = async (who: Person, kind: 'mine' | 'family' = 'mine') =>
  (await who.post(`/exports/${kind}`).expect(201)).body as ExportBody;

const jobOf = (who: Person, exportId: string, part: number) => ({ ...who.ctx, exportId, part });

const run = (who: Person, exportId: string, part: number) =>
  app.get(BuildPart).run(jobOf(who, exportId, part), FIRST);

const parts = (who: Person, exportId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('exportPart')
        .select(['number', 'status', 'size', 'storageKey', 'skipped'])
        .where('exportId', '=', exportId)
        .orderBy('number')
        .execute(),
    );

const orphans = (who: Person) =>
  app
    .get(FamilyDb)
    .run(who.ctx, async (trx) =>
      (await trx.selectFrom('orphanObject').select('storageKey').execute()).map(
        (r) => r.storageKey,
      ),
    );

const queued = async (exportId: string) =>
  (
    await sql<{ name: string; part: number | null }>`
      select name, (data->>'part')::int as part from pgboss.job
      where data->>'exportId' = ${exportId} order by created_on, part`.execute(db)
  ).rows;

/** A builder whose storage reads go through `wrap`. */
function builder(wrap: (key: string, n: number) => Promise<Readable>): BuildPart {
  let n = 0;
  const stub: BlobStorage = Object.create(storage, {
    read: { value: (key: string) => wrap(key, ++n) },
  });
  return new BuildPart(app.get(FamilyDb), app.get(JobsService), stub);
}

async function twoParts(who: Person) {
  const a = await stored(who, 'no-exif.jpg', { mime: 'image/jpeg', name: 'a.jpg', size: HUGE });
  const b = await stored(who, 'no-exif.jpg', { mime: 'image/jpeg', name: 'b.jpg', size: HUGE });
  return [a, b] as const;
}

describe('BuildPart', () => {
  it('a part holds each original byte for byte, each with its sidecar', async () => {
    const me = await newFamily().person();
    const photo = await stored(me, 'no-exif.jpg', {
      mime: 'image/jpeg',
      takenAtLocal: '2024-05-01T10:00:00',
    });
    const video = await stored(me, 'clip.mp4', {
      mime: 'video/mp4',
      kind: 'video',
      takenAtLocal: '2025-05-01T10:00:00',
      visibility: 'private',
    });
    const { id } = await ask(me);
    await run(me, id, 1);
    const [part] = await parts(me, id);
    const got = await zipEntries(storage, part!.storageKey!);
    expect(got.map((e) => e.name)).toEqual([
      '2024/no-exif.jpg',
      '2024/no-exif.jpg.json',
      '2025/clip.mp4',
      '2025/clip.mp4.json',
    ]);
    expect(got[0]!.bytes.equals(photo.bytes)).toBe(true);
    expect(got[2]!.bytes.equals(video.bytes)).toBe(true);
    expect(got[0]!.time.getTime()).toBe(new Date(2024, 4, 1, 10).getTime());
    expect(JSON.parse(got[3]!.bytes.toString('utf8'))).toMatchObject({
      version: 1,
      originalName: 'clip.mp4',
      visibility: 'private',
    });
  });

  it('a corrected picture goes as it was uploaded, and its sidecar says what was done (A8c)', async () => {
    const me = await newFamily().person();
    const photo = await stored(me, 'photo.heic', {
      mime: 'image/heic',
      takenAtLocal: '2024-05-01T10:00:00',
    });
    await withCopy(app, me.ctx, photo.id);
    const asked = await me.post('/exports/mine/estimate').expect(200);
    expect(asked.body.bytes).toBe(photo.bytes.length);
    const { id } = await ask(me);
    await run(me, id, 1);
    const [part] = await parts(me, id);
    const got = await zipEntries(storage, part!.storageKey!);
    expect(got.map((e) => e.name)).toEqual(['2024/photo.heic', '2024/photo.heic.json']);
    expect(got[0]!.bytes.equals(photo.bytes)).toBe(true);
    expect(JSON.parse(got[1]!.bytes.toString('utf8'))).toMatchObject({ edits: { turn: 90 } });
  });

  it('packs the pages of a document into its folder, and no made PDF (A8d)', async () => {
    const f = newFamily();
    const [owner, me] = [await f.person('owner'), await f.person()];
    const jpeg = { mime: 'image/jpeg' };
    const back = await stored(me, 'ocr-photo.jpg', { ...jpeg, name: 'back.jpg' });
    const front = await stored(me, 'no-exif.jpg', { ...jpeg, name: 'front.jpg' });
    const { id } = await kit.joined(me, [front, back], { title: 'ID card' });
    const pdf = await stored(me, 'text.pdf', { mime: 'application/pdf', name: 'made.pdf' });
    await kit.inFamily(me, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ blobId: pdf.blobId, pdfVersion: 1 })
        .where('id', '=', id)
        .execute();
      await trx.deleteFrom('asset').where('id', '=', pdf.id).execute();
    });
    const expected = [
      'Documents/ID card/01 front.jpg',
      'Documents/ID card/01 front.jpg.json',
      'Documents/ID card/02 back.jpg',
      'Documents/ID card/02 back.jpg.json',
    ];
    for (const [who, kind] of [
      [me, 'mine'],
      [owner, 'family'],
    ] as const) {
      const asked = await who.post(`/exports/${kind}/estimate`).expect(200);
      expect(asked.body).toMatchObject({
        ...{ items: 2, bytes: front.bytes.length + back.bytes.length },
      });
      const made = await ask(who, kind);
      await run(who, made.id, 1);
      const [part] = await parts(who, made.id);
      const got = await zipEntries(storage, part!.storageKey!);
      expect(got.map((e) => e.name)).toEqual(expected);
      expect(got[0]!.bytes.equals(front.bytes)).toBe(true);
      expect(got[2]!.bytes.equals(back.bytes)).toBe(true);
    }
  });

  it('finishing a part queues the next; the last makes the export ready and announces it', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    expect(await exportRow(app, me.ctx, id)).toMatchObject({ status: 'building', done: 1 });
    expect(await queued(id)).toEqual([
      { name: 'export.build-large', part: 1 },
      { name: 'export.build-large', part: 2 },
    ]);
    await run(me, id, 2);
    const body = (await me.get(`/exports/${id}`).expect(200)).body as ExportBody;
    expect(body).toMatchObject({ status: 'ready', done: 2, total: 2, skipped: 0 });
    expect(body.parts.map((p) => p.status)).toEqual(['ready', 'ready']);
    expect(body.size).toBe(body.parts[0]!.size! + body.parts[1]!.size!);
    expect(new Date(body.expiresAt!).getTime() - new Date(body.readyAt!).getTime()).toBe(7 * DAY);
    expect((await queued(id)).filter((j) => j.name === 'export.announce')).toHaveLength(1);
    await me.get(`/exports/${id}/parts/2/file`).expect(302);
  });

  it('retries wait out a short outage of the storage or the mail server', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    await run(me, id, 2);
    const { rows } = await sql<{ name: string; retryLimit: number; retryDelay: number }>`
      select name, retry_limit, retry_delay, retry_backoff from pgboss.job
      where data->>'exportId' = ${id} order by created_on, data->>'part'`.execute(db);
    const part = {
      name: 'export.build-large',
      retryLimit: 5,
      retryDelay: 60,
      retryBackoff: true,
    };
    expect(rows).toEqual([
      part,
      part,
      { name: 'export.announce', retryLimit: 8, retryDelay: 60, retryBackoff: true },
    ]);
  });

  it('a retry rebuilds only its part', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    const [before] = await parts(me, id);
    await expect(
      builder(async () => {
        throw new Error('network');
      }).run(jobOf(me, id, 2), FIRST),
    ).rejects.toThrow('network');
    await app.get(BuildPart).run(jobOf(me, id, 2), { retryCount: 1, retryLimit: 2 });
    expect((await parts(me, id))[0]).toEqual(before);
    expect(await exportRow(app, me.ctx, id)).toMatchObject({ status: 'ready', done: 2 });
  });

  it('a repeated job for a part already ready changes nothing', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    const [rows, jobs] = [await parts(me, id), await queued(id)];
    await run(me, id, 1);
    expect(await parts(me, id)).toEqual(rows);
    expect(await queued(id)).toEqual(jobs);
  });

  it('a file made private or trashed since the request is skipped and counted', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const other = await f.person();
    await stored(owner, 'no-exif.jpg', { mime: 'image/jpeg', name: 'kept.jpg' });
    const hidden = await stored(other, 'no-exif.jpg', { mime: 'image/jpeg', name: 'hidden.jpg' });
    const gone = await stored(owner, 'no-exif.jpg', { mime: 'image/jpeg', name: 'gone.jpg' });
    const { id } = await ask(owner, 'family');
    await app.get(FamilyDb).run(owner.ctx, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('id', '=', hidden.id)
        .execute();
      await trx
        .updateTable('asset')
        .set({ deletedAt: new Date(), deletedBy: owner.ctx.userId })
        .where('id', '=', gone.id)
        .execute();
    });
    await run(owner, id, 1);
    const [part] = await parts(owner, id);
    expect((await zipEntries(storage, part!.storageKey!)).map((e) => e.name)).toEqual([
      expect.stringMatching(/\/kept\.jpg$/),
      expect.stringMatching(/\/kept\.jpg\.json$/),
    ]);
    expect(await exportRow(app, owner.ctx, id)).toMatchObject({
      status: 'ready',
      done: 3,
      skipped: 2,
    });
  });

  it("a demoted owner's family export fails and its parts are orphaned", async () => {
    const owner = await newFamily().person('owner');
    await twoParts(owner);
    const { id } = await ask(owner, 'family');
    await run(owner, id, 1);
    const [first] = await parts(owner, id);
    await db
      .updateTable('member')
      .set({ role: 'member' })
      .where('organizationId', '=', owner.ctx.familyId)
      .where('userId', '=', owner.ctx.userId)
      .execute();
    await run(owner, id, 2);
    expect(await exportRow(app, owner.ctx, id)).toMatchObject({
      status: 'failed',
      error: 'NOT_A_MEMBER',
    });
    expect(await orphans(owner)).toContain(first!.storageKey);
    await owner.get(`/exports/${id}/parts/1/file`).expect(409);
  });

  it('the last failed attempt fails the export and orphans the built parts', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    const [first] = await parts(me, id);
    await builder(async () => {
      throw new Error('network');
    }).run(jobOf(me, id, 2), LAST);
    expect(await exportRow(app, me.ctx, id)).toMatchObject({
      status: 'failed',
      error: 'STORAGE_FAILED',
    });
    expect(await orphans(me)).toContain(first!.storageKey);
    // A new one may be asked for.
    await ask(me);
  });

  it('cancel between parts builds nothing more and orphans the built parts', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    await run(me, id, 1);
    const [first] = await parts(me, id);
    await me.del(`/exports/${id}`).expect(204);
    await run(me, id, 2);
    expect(await exportRow(app, me.ctx, id)).toMatchObject({ status: 'cancelled' });
    expect(await orphans(me)).toContain(first!.storageKey);
    expect((await parts(me, id)).map((p) => p.status)).not.toContain('ready');
  });

  it('cancel while a part is being built leaves none of its ZIP', async () => {
    const me = await newFamily().person();
    await twoParts(me);
    const { id } = await ask(me);
    let key: string | null = null;
    await builder(async (source) => {
      key = (await parts(me, id))[0]!.storageKey;
      await me.del(`/exports/${id}`).expect(204);
      return storage.read(source);
    }).run(jobOf(me, id, 1), FIRST);
    expect(key).toMatch(/-1-/);
    expect(await storage.head(key!)).toBeNull();
    expect(await exportRow(app, me.ctx, id)).toMatchObject({ status: 'cancelled' });
  });

  it('a departed export expires on the erase date when that comes first', async () => {
    const me = await newFamily().person();
    const { id: assetId } = await stored(me, 'no-exif.jpg', {
      mime: 'image/jpeg',
      visibility: 'private',
    });
    const deletedAt = new Date(Date.now() - 28 * DAY);
    const exportId = await app.get(FamilyDb).run(me.ctx, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ deletedAt, deletedBy: me.ctx.userId, trashedWithMember: true })
        .where('id', '=', assetId)
        .execute();
      const file = {
        id: assetId,
        originalName: 'a.jpg',
        kind: 'photo',
        sortAt: null,
        createdAt: new Date(),
        bytes: 1,
      };
      return (await startArchiveExport(trx, app.get(JobsService), me.ctx, 'departed', [file])).id;
    });
    await db.deleteFrom('member').where('userId', '=', me.ctx.userId).execute();
    await run(me, exportId, 1);
    const row = await exportRow(app, me.ctx, exportId);
    expect(row).toMatchObject({ status: 'ready', skipped: 0 });
    expect(new Date(row!.expiresAt!).getTime()).toBe(deletedAt.getTime() + 30 * DAY);
  });
});
