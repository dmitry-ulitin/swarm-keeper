import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily } from '../identity/testing.js';
import { BLOB_STORAGE, type BlobStorage, blobKey } from '../storage/index.js';
import { JobsService } from '../jobs/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { PROCESS_BLOB, RENDER_EDITS, TRANSCODE_VIDEO } from './jobs.js';
import { requestCopy } from './show-picture.js';
import { sha256, startArchiveApp } from './testing.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// It goes through every family that other specs have left in the database.
describe('CleanupUploads', { timeout: 60_000 }, () => {
  let app: INestApplication;
  let db: Database;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let cleanup: CleanupUploads;
  let a: FamilyContext;
  let b: FamilyContext;
  const now = new Date();

  beforeAll(async () => {
    ({ app, db } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    cleanup = app.get(CleanupUploads);
    const fa = await createFamily(db);
    const fb = await createFamily(db);
    a = { familyId: fa.familyId, userId: fa.ownerId };
    b = { familyId: fb.familyId, userId: fb.ownerId };
  });
  afterAll(() => app.close());

  /** An upload row with its object already in storage (single PUT) or a started multipart. */
  async function upload(
    ctx: FamilyContext,
    o: { createdAgo: number; activeAgo: number; status?: string; multipart?: boolean },
  ) {
    const blobId = randomUUID();
    const key = blobKey(ctx.familyId, blobId);
    const bytes = randomBytes(10);
    let multipartUploadId: string | null = null;
    if (o.multipart) {
      multipartUploadId = await storage.createMultipart(key, 'video/mp4');
      await fetch(await storage.presignPart(key, multipartUploadId, 1, 60), {
        method: 'PUT',
        body: bytes,
      });
    } else {
      const url = await storage.presignPut(key, {
        contentLength: 10,
        contentType: 'image/jpeg',
        expiresIn: 60,
      });
      await fetch(url, { method: 'PUT', body: bytes, headers: { 'content-type': 'image/jpeg' } });
    }
    const row = await familyDb.run(ctx, (trx) =>
      trx
        .insertInto('upload')
        .values({
          familyId: ctx.familyId,
          ownerId: ctx.userId,
          blobId,
          size: 10,
          mime: 'image/jpeg',
          claimedSha256: sha256(bytes),
          originalName: 'a.jpg',
          multipartUploadId,
          partSize: 16 * 1024 * 1024,
          status: o.status ?? 'pending',
          createdAt: new Date(now.getTime() - o.createdAgo),
          updatedAt: new Date(now.getTime() - o.activeAgo),
          lastActivityAt: new Date(now.getTime() - o.activeAgo),
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
    );
    return { id: row.id, key, blobId, multipartUploadId };
  }

  const statusOf = (ctx: FamilyContext, id: string) =>
    familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['status', 'errorCode'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );

  it('expires idle and too old pending uploads, in every family, and leaves the rest', async () => {
    const idle = await upload(a, { createdAgo: 2 * DAY, activeAgo: 25 * HOUR });
    const capped = await upload(a, { createdAgo: 8 * DAY, activeAgo: HOUR });
    const slow = await upload(a, { createdAgo: 3 * DAY, activeAgo: HOUR });
    const verifying = await upload(a, {
      createdAgo: 3 * DAY,
      activeAgo: HOUR,
      status: 'verifying',
    });
    const multipart = await upload(b, {
      createdAgo: 2 * DAY,
      activeAgo: 30 * HOUR,
      multipart: true,
    });

    const expired = await cleanup.run(now);
    expect(expired).toBeGreaterThanOrEqual(3);

    for (const [ctx, u] of [
      [a, idle],
      [a, capped],
      [b, multipart],
    ] as const) {
      expect(await statusOf(ctx, u.id)).toEqual({ status: 'failed', errorCode: 'UPLOAD_EXPIRED' });
      expect(await storage.head(u.key)).toBeNull();
    }
    expect(await statusOf(a, slow.id)).toEqual({ status: 'pending', errorCode: null });
    expect(await storage.head(slow.key)).toEqual({ size: 10 });
    expect(await statusOf(a, verifying.id)).toEqual({ status: 'verifying', errorCode: null });
    expect(await storage.head(verifying.key)).toEqual({ size: 10 });
    // The aborted multipart upload no longer accepts parts.
    await expect(
      storage.completeMultipart(multipart.key, multipart.multipartUploadId!, [
        { partNumber: 1, etag: '"x"' },
      ]),
    ).rejects.toThrow();
  });

  it('sweeps the reserved object of a deduplicated upload, never the blob it points to', async () => {
    // The blob that a deduplicated upload ended on, with its own object.
    const kept = await upload(a, { createdAgo: HOUR, activeAgo: HOUR, status: 'done' });
    await familyDb.run(a, (trx) =>
      trx
        .insertInto('blob')
        .values({
          id: kept.blobId,
          familyId: a.familyId,
          sha256: sha256(randomBytes(8)),
          size: 10,
          mime: 'image/jpeg',
          storageKey: kept.key,
        })
        .execute(),
    );
    // A done upload whose reserved object survived a failed delete: no blob has its id.
    const orphan = await upload(a, { createdAgo: HOUR, activeAgo: HOUR, status: 'done' });

    await cleanup.run(now);
    expect(await storage.head(orphan.key)).toBeNull();
    expect(await storage.head(kept.key)).toEqual({ size: 10 });
  });

  it('fails uploads stuck in verifying and frees their bytes unless a blob owns them', async () => {
    const stuck = await upload(a, {
      createdAgo: 2 * DAY,
      activeAgo: 25 * HOUR,
      status: 'verifying',
    });
    const settledBlob = await upload(a, {
      createdAgo: 2 * DAY,
      activeAgo: 25 * HOUR,
      status: 'verifying',
    });
    await familyDb.run(a, (trx) =>
      trx
        .insertInto('blob')
        .values({
          id: settledBlob.blobId,
          familyId: a.familyId,
          sha256: sha256(randomBytes(8)),
          size: 10,
          mime: 'image/jpeg',
          storageKey: settledBlob.key,
        })
        .execute(),
    );
    const recent = await upload(a, { createdAgo: HOUR, activeAgo: HOUR, status: 'verifying' });

    await cleanup.run(now);
    expect(await statusOf(a, stuck.id)).toEqual({ status: 'failed', errorCode: 'VERIFY_FAILED' });
    expect(await storage.head(stuck.key)).toBeNull();
    expect(await statusOf(a, settledBlob.id)).toEqual({
      status: 'failed',
      errorCode: 'VERIFY_FAILED',
    });
    expect(await storage.head(settledBlob.key)).toEqual({ size: 10 });
    expect(await statusOf(a, recent.id)).toEqual({ status: 'verifying', errorCode: null });
  });

  it('queues processing again for blobs still pending a day after they were stored', async () => {
    const blob = (createdAgo: number) =>
      familyDb.run(a, (trx) =>
        trx
          .insertInto('blob')
          .values({
            familyId: a.familyId,
            sha256: sha256(randomBytes(16)),
            size: 1,
            mime: 'image/jpeg',
            storageKey: 'k',
            createdAt: new Date(now.getTime() - createdAgo),
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const stuck = await blob(2 * DAY);
    const fresh = await blob(HOUR);
    const done = await blob(2 * DAY);
    const queued = await blob(2 * DAY);
    const hopeless = await blob(4 * DAY);
    await familyDb.run(a, (trx) =>
      trx
        .insertInto('asset')
        .values({
          familyId: a.familyId,
          ownerId: a.userId,
          blobId: hopeless.id,
          kind: 'photo',
          originalName: 'x.jpg',
        })
        .execute(),
    );
    // A job already waiting for this blob: no second one.
    await familyDb.run(a, (trx) =>
      app.get(JobsService).send(trx, PROCESS_BLOB, { familyId: a.familyId, blobId: queued.id }),
    );
    await familyDb.run(a, (trx) =>
      trx
        .updateTable('blob')
        .set({ processingStatus: 'ready' })
        .where('id', '=', done.id)
        .execute(),
    );
    await cleanup.run(now);
    const jobsFor = async (blobId: string) =>
      (
        await sql<{ data: unknown }>`select data from pgboss.job
          where name = 'asset.process-blob' and data->>'blobId' = ${blobId}`.execute(db)
      ).rows.map((r) => r.data);
    expect(await jobsFor(stuck.id)).toEqual([{ familyId: a.familyId, blobId: stuck.id }]);
    expect(await jobsFor(fresh.id)).toEqual([]);
    expect(await jobsFor(done.id)).toEqual([]);
    expect(await jobsFor(queued.id)).toHaveLength(1);
    // Three days of attempts: it fails, with its assets, instead of being queued forever.
    expect(await jobsFor(hopeless.id)).toEqual([]);
    const settled = await familyDb.run(a, async (trx) => ({
      blob: await trx
        .selectFrom('blob')
        .select(['processingStatus', 'processingError'])
        .where('id', '=', hopeless.id)
        .executeTakeFirstOrThrow(),
      assets: await trx
        .selectFrom('asset')
        .select('status')
        .where('blobId', '=', hopeless.id)
        .execute(),
    }));
    expect(settled).toEqual({
      blob: { processingStatus: 'failed', processingError: 'PROCESSING_FAILED' },
      assets: [{ status: 'failed' }],
    });
  });

  it('queues a transcode for ready videos without a rendition, an error or a waiting job', async () => {
    const family = await createFamily(db);
    const c: FamilyContext = { familyId: family.familyId, userId: family.ownerId };
    const blob = (o: { mime?: string; status?: string; videoError?: string }) =>
      familyDb.run(c, (trx) =>
        trx
          .insertInto('blob')
          .values({
            familyId: c.familyId,
            sha256: sha256(randomBytes(16)),
            size: 1,
            mime: o.mime ?? 'video/mp4',
            storageKey: 'k',
            processingStatus: o.status ?? 'ready',
            videoError: o.videoError ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const bare = await blob({});
    const broken = await blob({ videoError: 'CORRUPT_FILE' });
    const waiting = await blob({});
    const done = await blob({});
    const photo = await blob({ mime: 'image/jpeg' });
    const pending = await blob({ status: 'pending' });
    await familyDb.run(c, async (trx) => {
      await trx
        .insertInto('blobDerivative')
        .values({
          familyId: c.familyId,
          blobId: done.id,
          kind: 'video_720',
          storageKey: 'v',
          mime: 'video/mp4',
          size: 1,
          width: 2,
          height: 2,
        })
        .execute();
      await app
        .get(JobsService)
        .send(trx, TRANSCODE_VIDEO, { familyId: c.familyId, blobId: waiting.id });
    });
    await cleanup.run(now);
    const jobsFor = async (blobId: string) =>
      (
        await sql<{ data: unknown }>`select data from pgboss.job
          where name = ${TRANSCODE_VIDEO} and data->>'blobId' = ${blobId}`.execute(db)
      ).rows.map((r) => r.data);
    expect(await jobsFor(bare.id)).toEqual([{ familyId: c.familyId, blobId: bare.id }]);
    expect(await jobsFor(broken.id)).toEqual([]);
    expect(await jobsFor(waiting.id)).toHaveLength(1);
    expect(await jobsFor(done.id)).toEqual([]);
    expect(await jobsFor(photo.id)).toEqual([]);
    expect(await jobsFor(pending.id)).toEqual([]);
  });

  it('asks again for a corrected copy whose job was lost', async () => {
    const f = await createFamily(db);
    const c: FamilyContext = { familyId: f.familyId, userId: f.ownerId };
    const photo = (n: number) =>
      familyDb.run(c, async (trx) => {
        const blob = await trx
          .insertInto('blob')
          .values({
            ...{ familyId: c.familyId, sha256: sha256(randomBytes(8)), size: 1 },
            ...{ mime: 'image/jpeg', storageKey: `edits-${n}`, processingStatus: 'ready' },
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return trx
          .insertInto('asset')
          .values({
            ...{ familyId: c.familyId, ownerId: c.userId, blobId: blob.id, kind: 'photo' },
            ...{ originalName: 'a.jpg', status: 'ready' },
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      });
    const [lost, waiting, none] = [await photo(1), await photo(2), await photo(3)];
    await familyDb.run(c, async (trx) => {
      await trx
        .updateTable('asset')
        .set({ editsWanted: JSON.stringify({ turn: 90 }) })
        .where('id', '=', lost.id)
        .execute();
      await requestCopy(trx, app.get(JobsService), c.familyId, waiting.id, { turn: 180 });
    });
    await cleanup.run(now);
    const jobsFor = async (assetId: string) =>
      (
        await sql<{ data: unknown }>`select data from pgboss.job
          where name = ${RENDER_EDITS} and data->>'assetId' = ${assetId}`.execute(db)
      ).rows.map((r) => r.data);
    expect(await jobsFor(lost.id)).toEqual([
      expect.objectContaining({ familyId: c.familyId, assetId: lost.id, edits: { turn: 90 } }),
    ]);
    expect(await jobsFor(waiting.id)).toHaveLength(1);
    expect(await jobsFor(none.id)).toEqual([]);
  });
});
