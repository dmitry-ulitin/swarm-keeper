import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily, sessionFor } from '../identity/testing.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { ProcessBlob } from './process-blob.js';
import {
  type InitAnswer,
  fixture,
  putParts,
  sha256,
  startArchiveApp,
  uploadClient,
} from './testing.js';
import { VerifyUpload } from './verify-upload.js';

// The processing job against real Postgres and Garage; handlers are called directly.
describe('ProcessBlob', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let verify: VerifyUpload;
  let process: ProcessBlob;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    verify = app.get(VerifyUpload);
    process = app.get(ProcessBlob);
  });
  afterAll(() => app.close());

  /** Uploads a fixture into a fresh family and verifies it: an asset in `processing`. */
  async function stored(name: string, mime: string, extra: Record<string, unknown> = {}) {
    const family = await createFamily(db);
    const ctx: FamilyContext = { familyId: family.familyId, userId: family.ownerId };
    const client = uploadClient(app, await sessionFor(auth, db, family.ownerId, family.familyId));
    const bytes = await readFile(fixture(name));
    const answer = (
      await client
        .init({ size: bytes.length, mime, sha256: sha256(bytes), originalName: name, ...extra })
        .expect(201)
    ).body as InitAnswer;
    await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
    await verify.run({ familyId: ctx.familyId, userId: ctx.userId, uploadId: answer.uploadId! });
    const upload = await familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['blobId', 'assetId'])
        .where('id', '=', answer.uploadId!)
        .executeTakeFirstOrThrow(),
    );
    return {
      ctx,
      blobId: upload.blobId,
      assetId: upload.assetId!,
      job: { familyId: ctx.familyId, blobId: upload.blobId },
    };
  }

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

  it('gives a video its duration and date but no previews', async () => {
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
