import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { faceKit } from '../../faces/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createMember } from '../../identity/testing.js';
import { JobsService } from '../../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../../storage/index.js';
import { ProcessBlob } from '../process-blob.js';
import { startArchiveApp, storedFixture, withCopy } from '../testing.js';
import { TranscodeVideo } from '../transcode-video.js';
import { PurgeService, purgeAssets } from './purge.service.js';

// Permanent deletes against real Postgres and Garage.
describe('purge', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let purge: PurgeService;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    purge = app.get(PurgeService);
  });
  afterAll(() => app.close());

  async function trash(ctx: FamilyContext, assetId: string) {
    await familyDb.run(ctx, (trx) =>
      trx
        .updateTable('asset')
        .set({ deletedAt: new Date(), deletedBy: ctx.userId })
        .where('id', '=', assetId)
        .execute(),
    );
  }

  const keysOf = (ctx: FamilyContext, blobId: string) =>
    familyDb.run(ctx, async (trx) =>
      [
        ...(await trx.selectFrom('blob').select('storageKey').where('id', '=', blobId).execute()),
        ...(await trx
          .selectFrom('blobDerivative')
          .select('storageKey')
          .where('blobId', '=', blobId)
          .execute()),
      ].map((r) => r.storageKey),
    );

  const rows = (ctx: FamilyContext, blobId: string, assetId: string) =>
    familyDb.run(ctx, async (trx) => ({
      asset: await trx.selectFrom('asset').select('id').where('id', '=', assetId).execute(),
      blob: await trx.selectFrom('blob').select('id').where('id', '=', blobId).execute(),
      derivatives: await trx
        .selectFrom('blobDerivative')
        .select('id')
        .where('blobId', '=', blobId)
        .execute(),
      meta: await trx
        .selectFrom('photoMeta')
        .select('blobId')
        .where('blobId', '=', blobId)
        .execute(),
      tombstones: await trx
        .selectFrom('tombstone')
        .selectAll()
        .where('entityId', '=', assetId)
        .execute(),
      audit: await trx
        .selectFrom('auditEvent')
        .select(['action', 'actorId'])
        .where('targetId', '=', assetId)
        .where('action', '=', 'asset.purge')
        .execute(),
      orphans: await trx.selectFrom('orphanObject').select('storageKey').execute(),
    }));

  it('purge deletes the asset, its blob and every object, video_720 included', async () => {
    const s = await storedFixture(app, db, auth, 'clip.mp4', 'video/mp4');
    await app.get(ProcessBlob).run(s.job);
    await app.get(TranscodeVideo).run(s.job);
    const keys = await keysOf(s.ctx, s.blobId);
    expect(keys).toHaveLength(5);
    await trash(s.ctx, s.assetId);
    await familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, s.ctx.userId, [s.assetId], app.get(JobsService)),
    );
    await purge.sweep(s.ctx.familyId);
    const r = await rows(s.ctx, s.blobId, s.assetId);
    expect([r.asset, r.blob, r.derivatives, r.meta, r.orphans]).toEqual([[], [], [], [], []]);
    expect(r.tombstones).toEqual([expect.objectContaining({ entityType: 'asset' })]);
    expect(r.audit).toEqual([{ action: 'asset.purge', actorId: s.ctx.userId }]);
    for (const key of keys) expect(await storage.head(key)).toBeNull();
  });

  it('purge keeps bytes another asset uses', async () => {
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    await app.get(ProcessBlob).run(s.job);
    const other = await createMember(db, s.ctx.familyId, 'member');
    const add = (deleted: boolean) =>
      familyDb.run(s.ctx, (trx) =>
        trx
          .insertInto('asset')
          .values({
            familyId: s.ctx.familyId,
            ownerId: other.id,
            blobId: s.blobId,
            kind: 'photo',
            originalName: 'b.jpg',
            status: 'ready',
            ...(deleted && { deletedAt: new Date() }),
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const trashedTwin = await add(true);
    const keys = await keysOf(s.ctx, s.blobId);
    await trash(s.ctx, s.assetId);
    await familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService)),
    );
    await purge.sweep(s.ctx.familyId);
    let r = await rows(s.ctx, s.blobId, s.assetId);
    expect([r.asset, r.blob.length, r.derivatives.length, r.orphans]).toEqual([[], 1, 3, []]);
    const live = await add(false);
    await familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, null, [trashedTwin.id], app.get(JobsService)),
    );
    await purge.sweep(s.ctx.familyId);
    r = await rows(s.ctx, s.blobId, live.id);
    expect([r.asset.length, r.blob.length, r.derivatives.length, r.orphans]).toEqual([1, 1, 3, []]);
    for (const key of keys) expect(await storage.head(key)).not.toBeNull();
  });

  describe('of a turned photo (A8c)', () => {
    async function turned() {
      const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
      await app.get(ProcessBlob).run(s.job);
      const keys = await keysOf(s.ctx, s.blobId);
      return { ...s, keys, copy: await withCopy(app, s.ctx, s.assetId) };
    }
    const purged = async (ctx: FamilyContext, assetId: string) => {
      await trash(ctx, assetId);
      await familyDb.run(ctx, (trx) =>
        purgeAssets(trx, ctx.familyId, null, [assetId], app.get(JobsService)),
      );
      await purge.sweep(ctx.familyId);
    };
    const twin = async (ctx: FamilyContext, blobId: string) => {
      const other = await createMember(db, ctx.familyId, 'member');
      return familyDb.run(ctx, (trx) =>
        trx
          .insertInto('asset')
          .values({
            ...{ familyId: ctx.familyId, ownerId: other.id, blobId, kind: 'photo' },
            ...{ originalName: 'b.jpg', status: 'ready' },
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    };

    it('erases the uploaded file and the copy, with their previews', async () => {
      const s = await turned();
      expect(s.keys).toHaveLength(4);
      await purged(s.ctx, s.assetId);
      for (const blobId of [s.blobId, s.copy.copyId]) {
        const r = await rows(s.ctx, blobId, s.assetId);
        expect([r.asset, r.blob, r.derivatives, r.meta, r.orphans]).toEqual([[], [], [], [], []]);
      }
      for (const key of [...s.keys, ...s.copy.keys]) expect(await storage.head(key)).toBeNull();
    });

    it('erases the copy alone when somebody else has the uploaded file', async () => {
      const s = await turned();
      await twin(s.ctx, s.blobId);
      await purged(s.ctx, s.assetId);
      for (const key of s.keys) expect(await storage.head(key)).not.toBeNull();
      for (const key of s.copy.keys) expect(await storage.head(key)).toBeNull();
    });

    it('keeps the uploaded file of a turned photo when an unturned twin goes', async () => {
      const s = await turned();
      const other = await twin(s.ctx, s.blobId);
      await purged(s.ctx, other.id);
      for (const key of [...s.keys, ...s.copy.keys]) expect(await storage.head(key)).not.toBeNull();
    });
  });

  it('purge parks the pictures of faces: a drawn one with its photo, found ones with the bytes', async () => {
    const { newFamily, seed, seedFace } = faceKit(() => ({ app, db, auth }));
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const mine = await seed(a, { deleted: true });
    const theirs = await seed(b, { blobId: mine.blobId, deleted: true });
    await seedFace(a, mine.id);
    for (const { who, id, key } of [
      { who: a, id: mine.id, key: 'drawn-a' },
      { who: b, id: theirs.id, key: 'drawn-b' },
    ]) {
      const drawn = await seedFace(who, id, { drawn: true });
      await familyDb.run(who.ctx, (trx) =>
        trx.updateTable('face').set({ pictureKey: key }).where('id', '=', drawn).execute(),
      );
    }
    const state = () =>
      familyDb.run(a.ctx, async (trx) => ({
        found: (await trx.selectFrom('blobFace').select('pictureKey').execute()).map(
          (r) => r.pictureKey,
        ),
        parked: (
          await trx.selectFrom('orphanObject').select('storageKey').orderBy('storageKey').execute()
        ).map((r) => r.storageKey),
        faces: (await trx.selectFrom('face').select('assetId').execute()).map((r) => r.assetId),
      }));
    const purgeOne = (id: string) =>
      familyDb.run(a.ctx, (trx) =>
        purgeAssets(trx, a.ctx.familyId, null, [id], app.get(JobsService)),
      );
    const { found } = await state();
    expect(found).toHaveLength(1);
    await purgeOne(mine.id);
    expect(await state()).toEqual({ found, parked: ['drawn-a'], faces: [theirs.id] });
    await purgeOne(theirs.id);
    const end = await state();
    expect([end.found, end.faces]).toEqual([[], []]);
    expect(end.parked).toEqual(expect.arrayContaining(['drawn-a', 'drawn-b', ...found]));
  });

  it('purge leaves an asset that is no longer in the trash (restored meanwhile)', async () => {
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    await app.get(ProcessBlob).run(s.job);
    // A purge picked the id while it was in the trash; a restore won the row before the delete.
    await familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService)),
    );
    await purge.sweep(s.ctx.familyId);
    const r = await rows(s.ctx, s.blobId, s.assetId);
    expect([r.asset.length, r.blob.length, r.derivatives.length]).toEqual([1, 1, 3]);
    expect([r.tombstones, r.audit]).toEqual([[], []]);
  });

  it('two purges of the same asset at once leave one tombstone and one audit event', async () => {
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    await app.get(ProcessBlob).run(s.job);
    await trash(s.ctx, s.assetId);
    // Empty trash and the nightly job at once: the second starts before the first commits.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = familyDb.run(s.ctx, async (trx) => {
      await purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService));
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const second = familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService)),
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    await Promise.all([first, second]);
    const r = await rows(s.ctx, s.blobId, s.assetId);
    expect([r.tombstones.length, r.audit.length]).toEqual([1, 1]);
  });

  it('a failed storage delete is retried by the next sweep', async () => {
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    await app.get(ProcessBlob).run(s.job);
    await trash(s.ctx, s.assetId);
    await familyDb.run(s.ctx, (trx) =>
      purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService)),
    );
    let failures = 1;
    const flaky: BlobStorage = Object.create(storage, {
      delete: {
        value: (key: string) =>
          failures-- > 0 ? Promise.reject(new Error('storage down')) : storage.delete(key),
      },
    });
    const once = new PurgeService(familyDb, flaky);
    expect(await once.sweep(s.ctx.familyId)).toBe(3);
    expect((await rows(s.ctx, s.blobId, s.assetId)).orphans).toHaveLength(1);
    expect(await once.sweep(s.ctx.familyId)).toBe(1);
    expect((await rows(s.ctx, s.blobId, s.assetId)).orphans).toEqual([]);
  });
});
