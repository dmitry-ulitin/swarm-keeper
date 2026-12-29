import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily, sessionFor } from '../identity/testing.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, derivativeKey } from '../storage/index.js';
import { NAME_PLACES, TRANSCODE_VIDEO } from './jobs.js';
import { ProcessBlob } from './process-blob.js';
import { PurgeService, purgeAssets } from './trash/purge.service.js';
import {
  type InitAnswer,
  fixture,
  putParts,
  sha256,
  startArchiveApp,
  storedFixture,
  uploadClient,
} from './testing.js';

// The processing job against real Postgres and Garage; handlers are called directly.
describe('ProcessBlob', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let process: ProcessBlob;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    process = app.get(ProcessBlob);
  });
  afterAll(() => app.close());

  const stored = (name: string, mime: string, extra: Record<string, unknown> = {}) =>
    storedFixture(app, db, auth, name, mime, extra);

  const state = async (ctx: FamilyContext, blobId: string, assetId: string) =>
    familyDb.run(ctx, async (trx) => ({
      blob: await trx
        .selectFrom('blob')
        .selectAll()
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
      asset: await trx
        .selectFrom('asset')
        .selectAll()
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

  it('turns a JPEG into metadata, three previews and a ready asset with its capture time', async () => {
    const s = await stored('exif-orient6.jpg', 'image/jpeg');
    await process.run(s.job);
    const { blob, asset, meta, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({
      processingStatus: 'ready',
      processingError: null,
      width: 480,
      height: 640,
    });
    expect(meta).toMatchObject({
      cameraMake: 'Apple',
      cameraModel: 'iPhone 15',
      orientation: 6,
      takenAtLocal: '2023-07-14 18:05:09',
      takenAtOffset: 180,
    });
    expect(meta?.latitude).toBeCloseTo(55.75, 4);
    expect(asset).toMatchObject({
      status: 'ready',
      takenAtLocal: '2023-07-14 18:05:09',
      takenAtOffset: 180,
    });
    expect(derivatives.map((d) => [d.kind, d.width, d.height, d.mime])).toEqual([
      ['preview_1440', 480, 640, 'image/webp'],
      ['thumb_256', 192, 256, 'image/webp'],
      ['thumb_512', 384, 512, 'image/webp'],
    ]);
    for (const d of derivatives) {
      expect(d.storageKey).toBe(`families/${s.ctx.familyId}/blobs/${s.blobId}/${d.kind}.webp`);
      expect(await storage.head(d.storageKey)).toEqual({ size: Number(d.size) });
    }
  });

  it('asks for the name of the place of a photo that has one', async () => {
    const asked = async (name: string) => {
      const s = await stored(name, 'image/jpeg');
      await process.run(s.job);
      const { rows } = await sql<{ n: number }>`select count(*)::int as n from pgboss.job
        where name = ${NAME_PLACES} and data = ${JSON.stringify({ familyId: s.ctx.familyId })}::jsonb`.execute(
        db,
      );
      return rows[0]!.n;
    };
    expect(await asked('exif-orient6.jpg')).toBe(1);
    expect(await asked('no-exif.jpg')).toBe(0);
  });

  it('leaves the capture time of a no-EXIF PNG empty and keeps its file date', async () => {
    const s = await stored('screenshot.png', 'image/png', {
      fileModifiedAt: '2025-02-03T04:05:06Z',
    });
    await process.run(s.job);
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', width: 400, height: 300 });
    expect(asset).toMatchObject({ status: 'ready', takenAtLocal: null, takenAtOffset: null });
    expect(asset.fileModifiedAt).toEqual(new Date('2025-02-03T04:05:06Z'));
    expect(derivatives).toHaveLength(3);
  });

  it('decodes a HEIC', async () => {
    const s = await stored('photo.heic', 'image/heic');
    await process.run(s.job);
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', width: 800, height: 600 });
    expect(asset).toMatchObject({
      status: 'ready',
      takenAtLocal: '2024-08-01 12:00:00',
      takenAtOffset: 120,
    });
    expect(derivatives.map((d) => [d.kind, d.width, d.height])).toEqual([
      ['preview_1440', 800, 600],
      ['thumb_256', 341, 256],
      ['thumb_512', 683, 512],
    ]);
  });

  it('builds a RAW file’s previews from the JPEG it embeds', async () => {
    const s = await stored('raw.dng', 'image/x-adobe-dng');
    await process.run(s.job);
    const { blob, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob.processingStatus).toBe('ready');
    expect(derivatives.map((d) => [d.kind, d.width, d.height])).toEqual([
      ['preview_1440', 320, 240],
      ['thumb_256', 320, 240],
      ['thumb_512', 320, 240],
    ]);
  });

  it('turns a portrait RAW upright when only the RAW carries the orientation', async () => {
    const s = await stored('raw-portrait.dng', 'image/x-adobe-dng');
    await process.run(s.job);
    const { blob, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    // The RAW's own size, as displayed; the previews from the smaller embedded JPEG.
    expect(blob).toMatchObject({ processingStatus: 'ready', width: 24, height: 32 });
    expect(derivatives.map((d) => [d.kind, d.width, d.height])).toEqual([
      ['preview_1440', 240, 320],
      ['thumb_256', 192, 256],
      ['thumb_512', 240, 320],
    ]);
  });

  it('gives a portrait video its displayed dimensions', async () => {
    const s = await stored('clip-portrait.mp4', 'video/mp4');
    await process.run(s.job);
    const { blob } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', width: 120, height: 160 });
  });

  it('gives a video its duration, date and poster previews, and queues its transcode', async () => {
    const s = await stored('clip.mp4', 'video/mp4');
    await process.run(s.job);
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', width: 160, height: 120 });
    expect(blob.durationMs).toBeGreaterThanOrEqual(900);
    expect(asset).toMatchObject({
      status: 'ready',
      takenAtLocal: '2022-01-02 03:04:05',
      takenAtOffset: 0,
    });
    expect(derivatives.map((d) => [d.kind, d.width, d.height, d.mime])).toEqual([
      ['preview_1440', 160, 120, 'image/webp'],
      ['thumb_256', 160, 120, 'image/webp'],
      ['thumb_512', 160, 120, 'image/webp'],
    ]);
    for (const d of derivatives) {
      expect(await storage.head(d.storageKey)).toEqual({ size: Number(d.size) });
    }
    const jobs = await sql<{ data: unknown }>`select data from pgboss.job
      where name = ${TRANSCODE_VIDEO} and data->>'blobId' = ${s.blobId}`.execute(db);
    expect(jobs.rows.map((r) => r.data)).toEqual([{ familyId: s.ctx.familyId, blobId: s.blobId }]);
  });

  it('gives a portrait video an upright poster', async () => {
    const s = await stored('clip-portrait.mp4', 'video/mp4');
    await process.run(s.job);
    const { derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(derivatives.find((d) => d.kind === 'thumb_256')).toMatchObject({
      width: 120,
      height: 160,
    });
  });

  it('fails an unreadable video at once with CORRUPT_FILE', async () => {
    const s = await stored('clip.mp4', 'video/mp4');
    const original = await familyDb.run(s.ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select('storageKey')
        .where('id', '=', s.blobId)
        .executeTakeFirstOrThrow(),
    );
    const bytes = await readFile(fixture('clip.mp4'));
    await storage.put(original.storageKey, bytes.subarray(0, 2048), 'video/mp4');
    await expect(process.run(s.job)).resolves.toBeUndefined();
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'failed', processingError: 'CORRUPT_FILE' });
    expect(asset.status).toBe('failed');
    expect(derivatives).toEqual([]);
  });

  it('fails a corrupt file at once instead of retrying', async () => {
    const s = await stored('corrupt.jpg', 'image/jpeg');
    await expect(process.run(s.job)).resolves.toBeUndefined();
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'failed', processingError: 'CORRUPT_FILE' });
    expect(asset.status).toBe('failed');
    expect(derivatives).toEqual([]);
  });

  it('turns a PDF’s first page into three previews and counts its pages', async () => {
    const s = await stored('text.pdf', 'application/pdf');
    await process.run(s.job);
    const { blob, asset, meta, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'ready', pageCount: 2, height: 2048 });
    expect(asset).toMatchObject({ kind: 'document', status: 'ready' });
    expect(meta).toBeUndefined();
    expect(derivatives.map((d) => [d.kind, d.height])).toEqual([
      ['preview_1440', 1440],
      ['thumb_256', 256],
      ['thumb_512', 512],
    ]);
  });

  it('fails a password-protected PDF, which still downloads', async () => {
    const s = await stored('encrypted.pdf', 'application/pdf');
    await expect(process.run(s.job)).resolves.toBeUndefined();
    const { blob, asset, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'failed', processingError: 'PDF_ENCRYPTED' });
    expect(asset.status).toBe('failed');
    expect(derivatives).toEqual([]);
    await s.client.get(`/assets/${s.assetId}/original`).expect(302);
  });

  it('fails a broken PDF as unreadable', async () => {
    const s = await stored('truncated.pdf', 'application/pdf');
    await process.run(s.job);
    const { blob } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({ processingStatus: 'failed', processingError: 'PDF_UNREADABLE' });
  });

  it('runs twice without duplicates', async () => {
    const s = await stored('no-exif.jpg', 'image/jpeg');
    await process.run(s.job);
    const ctx = { familyId: s.ctx.familyId, userId: SYSTEM_ACTOR };
    await familyDb.run(ctx, (trx) =>
      trx
        .updateTable('blob')
        .set({ processingStatus: 'pending' })
        .where('id', '=', s.blobId)
        .execute(),
    );
    await process.run(s.job);
    const { blob, derivatives } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob.processingStatus).toBe('ready');
    expect(derivatives).toHaveLength(3);
  });

  it('leaves a ready blob alone', async () => {
    const s = await stored('no-offset.jpg', 'image/jpeg');
    await process.run(s.job);
    const before = await state(s.ctx, s.blobId, s.assetId);
    for (const d of before.derivatives) {
      await storage.delete(d.storageKey);
    }
    await process.run(s.job);
    const after = await state(s.ctx, s.blobId, s.assetId);
    expect(after.derivatives).toEqual(before.derivatives);
    expect(await storage.head(before.derivatives[0]!.storageKey)).toBeNull();
  });

  it('retries an error it cannot classify, and fails the blob on the last attempt', async () => {
    const s = await stored('no-exif.jpg', 'image/jpeg');
    const original = (await state(s.ctx, s.blobId, s.assetId)).blob.storageKey;
    await storage.delete(original);
    await expect(process.run(s.job, { retryCount: 0, retryLimit: 5 })).rejects.toThrow();
    expect((await state(s.ctx, s.blobId, s.assetId)).blob.processingStatus).toBe('pending');
    await expect(process.run(s.job, { retryCount: 5, retryLimit: 5 })).resolves.toBeUndefined();
    const { blob, asset } = await state(s.ctx, s.blobId, s.assetId);
    expect(blob).toMatchObject({
      processingStatus: 'failed',
      processingError: 'PROCESSING_FAILED',
    });
    expect(asset.status).toBe('failed');
  });

  it('ignores a job for a blob that does not exist', async () => {
    const family = await createFamily(db);
    await expect(
      process.run({ familyId: family.familyId, blobId: '0193b2f0-0000-7000-8000-000000000000' }),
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
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    await purgeNow(s);
    await expect(process.run(s.job)).resolves.toBeUndefined();
    expect(await blobGone(s)).toBe(true);
  });

  it('a blob purged while it is processed leaves no previews behind', async () => {
    const s = await storedFixture(app, db, auth, 'exif-orient6.jpg', 'image/jpeg');
    const put = storage.put.bind(storage);
    let purged = false;
    storage.put = async (key, bytes, type) => {
      await put(key, bytes, type);
      if (!purged) {
        purged = true;
        await purgeNow(s);
      }
    };
    try {
      await expect(process.run(s.job)).resolves.toBeUndefined();
    } finally {
      storage.put = put;
    }
    await sweep(s.ctx.familyId);
    expect(await blobGone(s)).toBe(true);
    for (const kind of ['thumb_256', 'thumb_512', 'preview_1440']) {
      expect(await storage.head(derivativeKey(s.ctx.familyId, s.blobId, kind))).toBeNull();
    }
  });
});

describe('processing through the queue', () => {
  it('takes an upload to a ready asset in a worker-mode app', async () => {
    const { app, db, auth } = await startArchiveApp({ worker: true });
    try {
      const family = await createFamily(db);
      const ctx = { familyId: family.familyId, userId: family.ownerId };
      const client = uploadClient(app, await sessionFor(auth, db, family.ownerId, family.familyId));
      const bytes = await readFile(fixture('exif-orient6.jpg'));
      const answer = (
        await client
          .init({
            size: bytes.length,
            mime: 'image/jpeg',
            sha256: sha256(bytes),
            originalName: 'a.jpg',
          })
          .expect(201)
      ).body as InitAnswer;
      await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
      const familyDb = app.get(FamilyDb);
      const deadline = Date.now() + 20_000;
      let status: string | undefined;
      while (Date.now() < deadline) {
        status = await familyDb.run(ctx, async (trx) => {
          const upload = await trx
            .selectFrom('upload')
            .select('assetId')
            .where('id', '=', answer.uploadId!)
            .executeTakeFirstOrThrow();
          if (!upload.assetId) return undefined;
          const asset = await trx
            .selectFrom('asset')
            .select('status')
            .where('id', '=', upload.assetId)
            .executeTakeFirstOrThrow();
          return asset.status;
        });
        if (status === 'ready') break;
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(status).toBe('ready');
    } finally {
      await app.close();
    }
  }, 30_000);
});
