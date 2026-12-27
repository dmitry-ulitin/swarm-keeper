import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, videoKey } from '../storage/index.js';
import { ProcessBlob } from './process-blob.js';
import { PurgeService, purgeAssets } from './trash/purge.service.js';
import { fixture, startArchiveApp, storedFixture } from './testing.js';
import { TranscodeVideo } from './transcode-video.js';

// The rendition job against real Postgres and Garage; handlers are called directly.
describe('TranscodeVideo', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let process: ProcessBlob;
  let transcode: TranscodeVideo;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    process = app.get(ProcessBlob);
    transcode = app.get(TranscodeVideo);
  });
  afterAll(() => app.close());

  /** A fixture uploaded and processed: a ready asset with its poster, its transcode queued. */
  async function ready(name: string, mime: string) {
    const s = await storedFixture(app, db, auth, name, mime);
    await process.run(s.job);
    return s;
  }

  const state = (ctx: FamilyContext, blobId: string, assetId: string) =>
    familyDb.run(ctx, async (trx) => ({
      blob: await trx
        .selectFrom('blob')
        .selectAll()
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
      asset: await trx
        .selectFrom('asset')
        .select('status')
        .where('id', '=', assetId)
        .executeTakeFirstOrThrow(),
      meta: await trx
        .selectFrom('photoMeta')
        .selectAll()
        .where('blobId', '=', blobId)
        .executeTakeFirst(),
      derivatives: await trx
        .selectFrom('blobDerivative')
        .selectAll()
        .where('blobId', '=', blobId)
        .orderBy('kind')
        .execute(),
    }));

  const originalKey = (ctx: FamilyContext, blobId: string) =>
    familyDb
      .run(ctx, (trx) =>
        trx
          .selectFrom('blob')
          .select('storageKey')
          .where('id', '=', blobId)
          .executeTakeFirstOrThrow(),
      )
      .then((b) => b.storageKey);

  it('writes video_720 with its size and dimensions', async () => {
    const s = await ready('clip-portrait.mp4', 'video/mp4');
    await transcode.run(s.job);
    const { blob, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    const video = derivatives.find((d) => d.kind === 'video_720');
    expect(video).toMatchObject({
      mime: 'video/mp4',
      width: 120,
      height: 160,
      storageKey: `families/${s.ctx.familyId}/blobs/${s.blobId}/video_720.mp4`,
    });
    expect(await storage.head(video!.storageKey)).toEqual({ size: Number(video!.size) });
    expect(blob.videoError).toBeNull();
  });

  it('adds a poster to a ready video that has none', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    // As A2 left videos: ready, with metadata, without previews.
    await familyDb.run(s.ctx, (trx) =>
      trx.deleteFrom('blobDerivative').where('blobId', '=', s.blobId).execute(),
    );
    const before = await state(s.ctx, s.blobId, s.assetId);
    await transcode.run(s.job);
    const after = await state(s.ctx, s.blobId, s.assetId);
    expect(after.derivatives.map((d) => d.kind)).toEqual([
      'preview_1440',
      'thumb_256',
      'thumb_512',
      'video_720',
    ]);
    expect(after.blob).toEqual(before.blob);
    expect(after.meta).toEqual(before.meta);
    expect(after.asset.status).toBe('ready');
  });

  it('records CORRUPT_FILE as the rendition error and leaves the asset ready', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    const bytes = await readFile(fixture('clip.mp4'));
    await storage.put(await originalKey(s.ctx, s.blobId), bytes.subarray(0, 2048), 'video/mp4');
    await expect(transcode.run(s.job, { retryCount: 0, retryLimit: 3 })).resolves.toBeUndefined();
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', videoError: 'CORRUPT_FILE' });
    expect(asset.status).toBe('ready');
    expect(derivatives.map((d) => d.kind)).not.toContain('video_720');
  });

  it('retries other failures and records PROCESSING_FAILED on the last attempt', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    await storage.delete(await originalKey(s.ctx, s.blobId));
    await expect(transcode.run(s.job, { retryCount: 0, retryLimit: 3 })).rejects.toThrow();
    expect((await state(s.ctx, s.blobId, s.assetId)).blob.videoError).toBeNull();
    await expect(transcode.run(s.job, { retryCount: 3, retryLimit: 3 })).resolves.toBeUndefined();
    const { blob, asset } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob.videoError).toBe('PROCESSING_FAILED');
    expect(asset.status).toBe('ready');
  });

  it('runs twice without duplicates', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    await transcode.run(s.job);
    await transcode.run(s.job);
    const { derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(derivatives.map((d) => d.kind)).toEqual([
      'preview_1440',
      'thumb_256',
      'thumb_512',
      'video_720',
    ]);
  });

  it('does nothing for a photo or a blob that is gone', async () => {
    const s = await ready('no-exif.jpg', 'image/jpeg');
    await transcode.run(s.job);
    const { derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(derivatives.map((d) => d.kind)).not.toContain('video_720');
    await expect(
      transcode.run({ familyId: s.ctx.familyId, blobId: randomUUID() }),
    ).resolves.toBeUndefined();
  });

  /** Deletes an asset for good, as the trash would, and sweeps its objects. */
  async function purgeNow(s: { ctx: FamilyContext; assetId: string }) {
    await app.get(FamilyDb).run(s.ctx, async (trx) => {
      // Only what is in the trash is purged.
      await trx
        .updateTable('asset')
        .set({ deletedAt: new Date() })
        .where('id', '=', s.assetId)
        .execute();
      await purgeAssets(trx, s.ctx.familyId, null, [s.assetId], app.get(JobsService));
    });
  }
  const sweep = (familyId: string) => app.get(PurgeService).sweep(familyId);
  const blobGone = async (s: { ctx: FamilyContext; blobId: string }) =>
    (
      await app
        .get(FamilyDb)
        .run(s.ctx, (trx) =>
          trx.selectFrom('blob').select('id').where('id', '=', s.blobId).execute(),
        )
    ).length === 0;

  it('a blob purged before its job runs is skipped', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    await purgeNow(s);
    await expect(transcode.run(s.job)).resolves.toBeUndefined();
    expect(await blobGone(s)).toBe(true);
  });

  it('a blob purged while it is transcoded leaves no rendition behind', async () => {
    const s = await ready('clip.mp4', 'video/mp4');
    const putStream = storage.putStream.bind(storage);
    storage.putStream = async (key, body, type) => {
      const stored = await putStream(key, body, type);
      await purgeNow(s);
      return stored;
    };
    try {
      await expect(transcode.run(s.job)).resolves.toBeUndefined();
    } finally {
      storage.putStream = putStream;
    }
    await sweep(s.ctx.familyId);
    expect(await blobGone(s)).toBe(true);
    expect(await storage.head(videoKey(s.ctx.familyId, s.blobId))).toBeNull();
  });
});
