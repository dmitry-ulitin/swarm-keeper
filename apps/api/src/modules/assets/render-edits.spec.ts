import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey, derivativeKey } from '../storage/index.js';
import { RENDER_EDITS, type RenderEditsJob } from './jobs.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
import { requestCopy, showPicture } from './show-picture.js';
import { startArchiveApp, storedFixture } from './testing.js';
import { PurgeService, purgeAssets } from './trash/purge.service.js';

// The job against real Postgres and Garage; the handler is called directly.
describe('RenderEdits', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let render: RenderEdits;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    render = app.get(RenderEdits);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => app.close());

  async function ready(name = 'exif-orient6.jpg', mime = 'image/jpeg') {
    const s = await storedFixture(app, db, auth, name, mime);
    await app.get(ProcessBlob).run(s.job);
    return s;
  }
  type Stored = Awaited<ReturnType<typeof ready>>;

  const jobsFor = async (assetId: string) =>
    (
      await sql<{ data: RenderEditsJob }>`select data from pgboss.job
        where name = ${RENDER_EDITS} and data->>'assetId' = ${assetId}
        order by created_on, id`.execute(db)
    ).rows.map((r) => r.data);

  /** Asks for a turn; returns the job it queued. */
  async function request(s: Stored, turn: 90 | 180 | 270): Promise<RenderEditsJob> {
    const before = (await jobsFor(s.assetId)).map((j) => j.blobId);
    await familyDb.run(s.ctx, (trx) =>
      requestCopy(trx, app.get(JobsService), s.ctx.familyId, s.assetId, { turn }),
    );
    const fresh = (await jobsFor(s.assetId)).filter((j) => !before.includes(j.blobId));
    expect(fresh).toHaveLength(1);
    return fresh[0]!;
  }

  const asset = (s: Stored) =>
    familyDb.run(s.ctx, (trx) =>
      trx.selectFrom('asset').selectAll().where('id', '=', s.assetId).executeTakeFirstOrThrow(),
    );
  const blob = (ctx: FamilyContext, id: string) =>
    familyDb.run(ctx, async (trx) => ({
      row: await trx.selectFrom('blob').selectAll().where('id', '=', id).executeTakeFirst(),
      meta: await trx
        .selectFrom('photoMeta')
        .selectAll()
        .where('blobId', '=', id)
        .executeTakeFirst(),
      derivatives: await trx
        .selectFrom('blobDerivative')
        .select(['kind', 'storageKey', 'width', 'height'])
        .where('blobId', '=', id)
        .orderBy('kind')
        .execute(),
    }));
  const keysOf = (ctx: FamilyContext, id: string) => [
    blobKey(ctx.familyId, id),
    ...(['thumb_256', 'thumb_512', 'preview_1440'] as const).map((k) =>
      derivativeKey(ctx.familyId, id, k),
    ),
  ];
  const kept = async (keys: string[]) =>
    (await Promise.all(keys.map((k) => storage.head(k)))).filter((o) => o !== null).length;
  const sweep = (s: Stored) => app.get(PurgeService).sweep(s.ctx.familyId);

  it('makes the turned file and shows it, with all that is known of the uploaded one', async () => {
    const s = await ready();
    await familyDb.run(s.ctx, (trx) =>
      trx
        .updateTable('photoMeta')
        .set({ latitude: 55.75, longitude: 37.62, placesVersion: 'x' })
        .where('blobId', '=', s.blobId)
        .execute(),
    );
    const before = await asset(s);
    const original = await blob(s.ctx, s.blobId);
    const job = await request(s, 90);
    expect((await asset(s)).editsWanted).toEqual({ turn: 90 });
    await render.run(job);

    const after = await asset(s);
    expect(after).toMatchObject({
      blobId: job.blobId,
      originalBlobId: s.blobId,
      edits: { turn: 90 },
      editsWanted: null,
      editsError: null,
      pictureVersion: 1,
      status: 'ready',
      takenAtLocal: before.takenAtLocal,
      takenAtOffset: before.takenAtOffset,
      sortAt: before.sortAt,
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const copy = await blob(s.ctx, job.blobId);
    expect(copy.row).toMatchObject({
      processingStatus: 'ready',
      mime: 'image/jpeg',
      width: original.row!.height,
      height: original.row!.width,
      storageKey: blobKey(s.ctx.familyId, job.blobId),
    });
    expect(Number(copy.row!.size)).toBe((await storage.head(copy.row!.storageKey))!.size);
    expect(copy.derivatives.map((d) => d.kind)).toEqual(original.derivatives.map((d) => d.kind));
    expect(await kept(keysOf(s.ctx, job.blobId))).toBe(4);
    expect({ ...copy.meta, createdAt: null }).toEqual({
      ...original.meta,
      blobId: job.blobId,
      orientation: 1,
      createdAt: null,
    });
  });

  it('turns the uploaded file, never the copy, and erases the copy shown before', async () => {
    const s = await ready();
    const first = await request(s, 90);
    await render.run(first);
    const second = await request(s, 180);
    const read = vi.spyOn(storage, 'read');
    await render.run(second);
    expect(read.mock.calls).toEqual([[blobKey(s.ctx.familyId, s.blobId)]]);
    expect(await asset(s)).toMatchObject({
      blobId: second.blobId,
      originalBlobId: s.blobId,
      edits: { turn: 180 },
      pictureVersion: 2,
    });
    await sweep(s);
    expect((await blob(s.ctx, first.blobId)).row).toBeUndefined();
    expect(await kept(keysOf(s.ctx, first.blobId))).toBe(0);
    expect(await kept(keysOf(s.ctx, s.blobId))).toBe(4);
  });

  it('shows the uploaded file again', async () => {
    const s = await ready();
    const job = await request(s, 270);
    await render.run(job);
    await familyDb.run(s.ctx, (trx) =>
      showPicture(trx, app.get(JobsService), s.ctx.familyId, s.assetId, null),
    );
    expect(await asset(s)).toMatchObject({
      blobId: s.blobId,
      originalBlobId: null,
      edits: null,
      editsWanted: null,
      pictureVersion: 2,
    });
    await sweep(s);
    expect(await kept(keysOf(s.ctx, job.blobId))).toBe(0);
  });

  describe('when another turn is asked for meanwhile', () => {
    const settled = async (s: Stored, last: RenderEditsJob, other: RenderEditsJob) => {
      expect(await asset(s)).toMatchObject({
        blobId: last.blobId,
        edits: { turn: 180 },
        editsWanted: null,
      });
      await sweep(s);
      expect(await kept(keysOf(s.ctx, other.blobId))).toBe(0);
      expect(await kept(keysOf(s.ctx, last.blobId))).toBe(4);
    };

    it('the last one wins, whichever job runs first', async () => {
      for (const swapped of [false, true]) {
        const s = await ready();
        const first = await request(s, 90);
        const last = await request(s, 180);
        for (const job of swapped ? [last, first] : [first, last]) await render.run(job);
        await settled(s, last, first);
      }
    });

    it('a copy already stored is thrown away', async () => {
      const s = await ready();
      const first = await request(s, 90);
      const put = storage.put.bind(storage);
      let last: RenderEditsJob | undefined;
      vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
        await put(...args);
        last ??= await request(s, 180);
      });
      await render.run(first);
      expect(await asset(s)).toMatchObject({ blobId: s.blobId, editsWanted: { turn: 180 } });
      await render.run(last!);
      await settled(s, last!, first);
    });
  });

  it('parks what it stored when the photo is erased meanwhile', async () => {
    const s = await ready();
    const job = await request(s, 90);
    const put = storage.put.bind(storage);
    let erased = false;
    vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      await put(...args);
      if (erased) return;
      erased = true;
      await familyDb.run(s.ctx, async (trx) => {
        await trx
          .updateTable('asset')
          .set({ deletedAt: new Date() })
          .where('id', '=', s.assetId)
          .execute();
        await purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService));
      });
    });
    await render.run(job);
    await sweep(s);
    expect(await kept([...keysOf(s.ctx, job.blobId), ...keysOf(s.ctx, s.blobId)])).toBe(0);
  });

  it('tries again, then says that it failed and shows what it did', async () => {
    const s = await ready();
    const job = await request(s, 90);
    vi.spyOn(storage, 'put').mockRejectedValue(new Error('storage is down'));
    await expect(render.run(job, { retryCount: 2, retryLimit: 3 })).rejects.toThrow('down');
    expect(await asset(s)).toMatchObject({ editsWanted: { turn: 90 }, editsError: null });
    await render.run(job, { retryCount: 3, retryLimit: 3 });
    expect(await asset(s)).toMatchObject({
      blobId: s.blobId,
      edits: null,
      editsWanted: null,
      editsError: 'EDIT_FAILED',
      pictureVersion: 0,
    });
    // Asked for again, the error is of the past.
    await request(s, 90);
    expect((await asset(s)).editsError).toBeNull();
  });

  it('leaves nothing in storage when it fails at the end', async () => {
    const s = await ready();
    const job = await request(s, 90);
    const put = storage.put.bind(storage);
    let calls = 0;
    vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      if (++calls === 3) throw new Error('storage is down');
      await put(...args);
    });
    await render.run(job, { retryCount: 3, retryLimit: 3 });
    await sweep(s);
    expect(await kept(keysOf(s.ctx, job.blobId))).toBe(0);
  });

  it('a failure of an old turn says nothing about the new one', async () => {
    const s = await ready();
    const first = await request(s, 90);
    let last: RenderEditsJob | undefined;
    const spy = vi.spyOn(storage, 'put').mockImplementation(async () => {
      last ??= await request(s, 180);
      throw new Error('storage is down');
    });
    await render.run(first, { retryCount: 3, retryLimit: 3 });
    spy.mockRestore();
    expect(await asset(s)).toMatchObject({ editsWanted: { turn: 180 }, editsError: null });
    await render.run(last!);
    expect((await asset(s)).edits).toEqual({ turn: 180 });
  });
});
