import { randomBytes } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily, createMember, ownerDatabase, sessionFor } from '../identity/testing.js';
import { BLOB_STORAGE, type BlobStorage, blobKey } from '../storage/index.js';
import {
  type InitAnswer,
  putParts,
  sha256,
  startArchiveApp,
  uploadClient,
  withCopy,
} from './testing.js';
import { VerifyUpload } from './verify-upload.js';

// The verification job against real Postgres and Garage; the handler is called directly.
describe('VerifyUpload', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let storage: BlobStorage;
  let verify: VerifyUpload;
  let familyId: string;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    storage = app.get(BLOB_STORAGE);
    verify = app.get(VerifyUpload);
    ({ familyId } = await createFamily(db));
  });
  afterAll(() => app.close());

  async function person(role = 'member') {
    const user = await createMember(db, familyId, role);
    const ctx: FamilyContext = { familyId, userId: user.id };
    return { user, ctx, client: uploadClient(app, await sessionFor(auth, db, user.id, familyId)) };
  }

  /** Uploads `bytes` (claiming `claimed`, default their real hash) up to `verifying`. */
  async function uploaded(
    who: Awaited<ReturnType<typeof person>>,
    bytes: Uint8Array,
    claimed = sha256(bytes),
    mime = 'image/jpeg',
    extra: Record<string, unknown> = {},
  ) {
    const answer = (
      await who.client
        .init({ size: bytes.length, mime, sha256: claimed, originalName: 'IMG_1.JPG', ...extra })
        .expect(201)
    ).body as InitAnswer;
    await who.client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
    const row = await familyDb.run(who.ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['blobId'])
        .where('id', '=', answer.uploadId!)
        .executeTakeFirstOrThrow(),
    );
    return {
      uploadId: answer.uploadId!,
      key: blobKey(familyId, row.blobId),
      blobId: row.blobId,
      job: { familyId, userId: who.user.id, uploadId: answer.uploadId! },
    };
  }

  const uploadOf = (ctx: FamilyContext, id: string) =>
    familyDb.run(ctx, (trx) =>
      trx.selectFrom('upload').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
    );
  const assetsOn = (ctx: FamilyContext, blobId: string) =>
    familyDb.run(ctx, (trx) =>
      trx.selectFrom('asset').selectAll().where('blobId', '=', blobId).execute(),
    );
  const blobsWith = (ctx: FamilyContext, hash: string) =>
    familyDb.run(ctx, (trx) =>
      trx.selectFrom('blob').selectAll().where('sha256', '=', hash).execute(),
    );
  const auditFor = (ctx: FamilyContext, assetId: string) =>
    familyDb.run(ctx, (trx) =>
      trx.selectFrom('auditEvent').selectAll().where('targetId', '=', assetId).execute(),
    );

  it('an upload finishing while its owner is being removed leaves no live file behind', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(100));
    // The removal holds the member row, as MembersService.exit does, while the verify runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const removal = db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('member')
        .select('id')
        .where('organizationId', '=', familyId)
        .where('userId', '=', who.user.id)
        .forUpdate()
        .execute();
      locked();
      await held;
      await trx
        .deleteFrom('member')
        .where('organizationId', '=', familyId)
        .where('userId', '=', who.user.id)
        .execute();
    });
    await lockTaken;
    const verifying = verify.run(up.job);
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await removal;
    await verifying;
    expect(await uploadOf(who.ctx, up.uploadId)).toMatchObject({
      status: 'failed',
      errorCode: 'FORBIDDEN',
    });
    expect(await assetsOn(who.ctx, up.blobId)).toEqual([]);
  });

  it('turns fresh bytes into a blob, an asset and an audit event', async () => {
    const who = await person();
    const bytes = randomBytes(100);
    const up = await uploaded(who, bytes);
    await verify.run(up.job);

    const upload = await uploadOf(who.ctx, up.uploadId);
    expect(upload).toMatchObject({ status: 'done', errorCode: null });
    const blobs = await blobsWith(who.ctx, sha256(bytes));
    expect(blobs).toHaveLength(1);
    expect(blobs[0]).toMatchObject({
      id: up.blobId,
      size: '100',
      mime: 'image/jpeg',
      storageKey: up.key,
    });
    const assets = await assetsOn(who.ctx, up.blobId);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({
      id: upload.assetId,
      ownerId: who.user.id,
      kind: 'photo',
      visibility: 'private',
      status: 'processing',
      originalName: 'IMG_1.JPG',
    });
    expect(await auditFor(who.ctx, upload.assetId!)).toEqual([
      expect.objectContaining({
        actorId: who.user.id,
        action: 'asset.upload',
        targetType: 'asset',
        targetId: upload.assetId,
      }),
    ]);
    expect(await storage.head(up.key)).toEqual({ size: 100 });
  });

  const processJobsFor = async (blobId: string) =>
    (
      await sql<{ data: unknown }>`select data from pgboss.job
        where name = 'asset.process-blob' and data->>'blobId' = ${blobId}`.execute(db)
    ).rows.map((r) => r.data);

  /** A's copy goes private, so init cannot answer "exists" to the next uploader. */
  const hide = (ctx: FamilyContext, blobId: string) =>
    familyDb.run(ctx, (trx) =>
      trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('blobId', '=', blobId)
        .where('ownerId', '=', ctx.userId)
        .execute(),
    );

  it('an upload reaching an asset the owner already has keeps its visibility', async () => {
    const who = await person();
    const bytes = randomBytes(100);
    // Both started before either was verified, so init could not answer "exists".
    const first = await uploaded(who, bytes);
    const second = await uploaded(who, bytes);
    await verify.run(first.job);
    const assetId = (await uploadOf(who.ctx, first.uploadId)).assetId!;
    await familyDb.run(who.ctx, (trx) =>
      trx.updateTable('asset').set({ visibility: 'family' }).where('id', '=', assetId).execute(),
    );
    await verify.run(second.job);
    expect(await uploadOf(who.ctx, second.uploadId)).toMatchObject({ status: 'done', assetId });
    expect((await assetsOn(who.ctx, first.blobId)).map((a) => a.visibility)).toEqual(['family']);
  });

  it('queues processing once for fresh bytes and not for a dedup', async () => {
    const a = await person();
    const b = await person();
    const bytes = randomBytes(80);
    const first = await uploaded(a, bytes);
    await verify.run(first.job);
    expect(await processJobsFor(first.blobId)).toEqual([{ familyId, blobId: first.blobId }]);
    await hide(a.ctx, first.blobId);
    const second = await uploaded(b, bytes);
    await verify.run(second.job);
    expect(await processJobsFor(first.blobId)).toHaveLength(1);
    expect(await processJobsFor(second.blobId)).toHaveLength(0);
  });

  it('gives an asset on an already processed blob its state at once', async () => {
    const a = await person();
    const b = await person();
    const c = await person();
    const ready = randomBytes(81);
    const first = await uploaded(a, ready);
    await verify.run(first.job);
    await familyDb.run(a.ctx, async (trx) => {
      await trx
        .updateTable('blob')
        .set({ processingStatus: 'ready' })
        .where('id', '=', first.blobId)
        .execute();
      await trx
        .insertInto('photoMeta')
        .values({
          familyId,
          blobId: first.blobId,
          takenAtLocal: '2023-07-14 18:05:09',
          takenAtOffset: 180,
        })
        .execute();
    });
    await hide(a.ctx, first.blobId);
    const second = await uploaded(b, ready);
    await verify.run(second.job);
    const [onReady] = (await assetsOn(b.ctx, first.blobId)).filter((x) => x.ownerId === b.user.id);
    expect(onReady).toMatchObject({ status: 'ready', takenAtOffset: 180 });
    expect(String(onReady?.takenAtLocal)).toMatch(/2023/);

    const broken = randomBytes(82);
    const third = await uploaded(a, broken);
    await verify.run(third.job);
    await familyDb.run(a.ctx, (trx) =>
      trx
        .updateTable('blob')
        .set({ processingStatus: 'failed', processingError: 'CORRUPT_FILE' })
        .where('id', '=', third.blobId)
        .execute(),
    );
    await hide(a.ctx, third.blobId);
    const fourth = await uploaded(c, broken);
    await verify.run(fourth.job);
    const [onFailed] = (await assetsOn(c.ctx, third.blobId)).filter((x) => x.ownerId === c.user.id);
    expect(onFailed?.status).toBe('failed');
  });

  it('never leaves a dedup stuck in processing when the blob settles meanwhile', async () => {
    const a = await person();
    const b = await person();
    const bytes = randomBytes(84);
    const first = await uploaded(a, bytes);
    await verify.run(first.job);
    await hide(a.ctx, first.blobId);
    const second = await uploaded(b, bytes);

    // Verification pauses right after inserting B's asset, its transaction still open: a run
    // of processing settles the blob in that window.
    const owner = ownerDatabase();
    await sql`create or replace function test_pause_asset_insert() returns trigger
      language plpgsql as $$ begin perform pg_sleep(1.5); return new; end $$`.execute(owner);
    await sql`create trigger test_pause_asset_insert before insert on asset for each row
      when (new.blob_id = ${sql.lit(first.blobId)}::uuid)
      execute function test_pause_asset_insert()`.execute(owner);
    try {
      const verifying = verify.run(second.job);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const { rows } = await sql<{ n: string }>`select count(*) as n from pg_stat_activity
          where wait_event = 'PgSleep' and query like 'insert into "asset"%'`.execute(owner);
        if (Number(rows[0]?.n) > 0 || Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      // What ProcessBlob.settle does, as a run that finished processing now.
      await familyDb.run(a.ctx, async (trx) => {
        await trx
          .selectFrom('blob')
          .select('id')
          .where('id', '=', first.blobId)
          .forUpdate()
          .execute();
        await trx
          .updateTable('blob')
          .set({ processingStatus: 'ready' })
          .where('id', '=', first.blobId)
          .execute();
        await trx
          .updateTable('asset')
          .set({ status: 'ready' })
          .where('blobId', '=', first.blobId)
          .where('status', '=', 'processing')
          .execute();
      });
      await verifying;
    } finally {
      await sql`drop trigger if exists test_pause_asset_insert on asset`.execute(owner);
      await owner.destroy();
    }
    const mine = (await assetsOn(b.ctx, first.blobId)).filter((x) => x.ownerId === b.user.id);
    expect(mine.map((x) => x.status)).toEqual(['ready']);
  }, 20_000);

  it('keeps the file modification date on the asset', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(83), undefined, 'image/png', {
      fileModifiedAt: '2021-03-04T05:06:07Z',
    });
    await verify.run(up.job);
    const [asset] = await assetsOn(who.ctx, up.blobId);
    expect(asset?.fileModifiedAt).toEqual(new Date('2021-03-04T05:06:07Z'));
  });

  it('marks a video as a video', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(10), undefined, 'video/mp4');
    await verify.run(up.job);
    const { assetId } = await uploadOf(who.ctx, up.uploadId);
    const [asset] = await familyDb.run(who.ctx, (trx) =>
      trx.selectFrom('asset').select('kind').where('id', '=', assetId!).execute(),
    );
    expect(asset?.kind).toBe('video');
  });

  const documentOf = (ctx: FamilyContext, assetId: string) =>
    familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('asset')
        .leftJoin('documentMeta', 'documentMeta.assetId', 'asset.id')
        .select(['asset.kind', 'asset.visibility', 'asset.blobId', 'documentMeta.title'])
        .where('asset.id', '=', assetId)
        .executeTakeFirstOrThrow(),
    );

  it('makes a PDF a private document titled after its name', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(20), undefined, 'application/pdf', {
      originalName: 'Свидетельство 1952.pdf',
    });
    await verify.run(up.job);
    const { assetId } = await uploadOf(who.ctx, up.uploadId);
    expect(await documentOf(who.ctx, assetId!)).toMatchObject({
      kind: 'document',
      visibility: 'private',
      title: 'Свидетельство 1952',
    });
  });

  it('makes an image a document when asked', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(20), undefined, 'image/jpeg', {
      kind: 'document',
    });
    expect((await uploadOf(who.ctx, up.uploadId)).kind).toBe('document');
    await verify.run(up.job);
    const { assetId } = await uploadOf(who.ctx, up.uploadId);
    expect(await documentOf(who.ctx, assetId!)).toMatchObject({ kind: 'document', title: 'IMG_1' });
  });

  it('answers a document upload of your own photo with that photo', async () => {
    const who = await person();
    const bytes = randomBytes(20);
    const up = await uploaded(who, bytes);
    await verify.run(up.job);
    const { assetId } = await uploadOf(who.ctx, up.uploadId);
    const res = await who.client
      .init({
        size: bytes.length,
        mime: 'image/jpeg',
        sha256: sha256(bytes),
        originalName: 'x.jpg',
        kind: 'document',
      })
      .expect(200);
    expect(res.body).toEqual({ status: 'exists', assetId, kind: 'photo' });
  });

  it('gives a document upload of a family photo its own document on the same bytes', async () => {
    const b = await person();
    const a = await person();
    const bytes = randomBytes(20);
    const first = await uploaded(b, bytes);
    await verify.run(first.job);
    const photoId = (await uploadOf(b.ctx, first.uploadId)).assetId!;
    await familyDb.run(b.ctx, (trx) =>
      trx.updateTable('asset').set({ visibility: 'family' }).where('id', '=', photoId).execute(),
    );
    // A plain upload is told the family has it.
    await a.client
      .init({ size: bytes.length, mime: 'image/jpeg', sha256: sha256(bytes), originalName: 'y' })
      .expect(200);

    const up = await uploaded(a, bytes, undefined, 'image/jpeg', { kind: 'document' });
    await verify.run(up.job);
    const docId = (await uploadOf(a.ctx, up.uploadId)).assetId!;
    expect(docId).not.toBe(photoId);
    const doc = await documentOf(a.ctx, docId);
    expect(doc).toMatchObject({ kind: 'document', blobId: first.blobId });
    expect((await documentOf(b.ctx, photoId)).kind).toBe('photo');
  });

  it('dedup answers like a fresh upload', async () => {
    const a = await person();
    const b = await person();
    const bytes = randomBytes(64);
    const first = await uploaded(a, bytes);
    await verify.run(first.job);
    // A's copy is private, so init cannot answer "exists" to B: only the worker sees the match.
    await familyDb.run(a.ctx, (trx) =>
      trx
        .updateTable('asset')
        .set({ visibility: 'private' })
        .where('blobId', '=', first.blobId)
        .execute(),
    );

    const fresh = await uploaded(b, randomBytes(64));
    await verify.run(fresh.job);
    const dup = await uploaded(b, bytes);
    await verify.run(dup.job);

    const shape = (body: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v]));
    const freshBody = (await b.client.status(fresh.uploadId).expect(200)).body;
    const dupBody = (await b.client.status(dup.uploadId).expect(200)).body;
    expect(shape(dupBody)).toEqual(shape(freshBody));
    expect(dupBody.status).toBe('done');

    const assets = await assetsOn(a.ctx, first.blobId);
    expect(assets.map((x) => x.ownerId).sort()).toEqual([a.user.id, b.user.id].sort());
    expect(await blobsWith(a.ctx, sha256(bytes))).toHaveLength(1);
    expect(await storage.head(dup.key)).toBeNull();
    expect(await storage.head(first.key)).toEqual({ size: 64 });
  });

  it('gives one asset to the same person uploading the same bytes twice', async () => {
    const who = await person();
    const bytes = randomBytes(32);
    // Two pending uploads before either is verified: init's "exists" cannot catch the second.
    const one = await uploaded(who, bytes);
    const two = await uploaded(who, bytes);
    await verify.run(one.job);
    await verify.run(two.job);
    const u1 = await uploadOf(who.ctx, one.uploadId);
    const u2 = await uploadOf(who.ctx, two.uploadId);
    expect(u1.status).toBe('done');
    expect(u2.status).toBe('done');
    expect(u2.assetId).toBe(u1.assetId);
    expect(await auditFor(who.ctx, u1.assetId!)).toHaveLength(1);
    expect(await storage.head(two.key)).toBeNull();
  });

  it('a file uploaded again after its photo was turned ends with that photo', async () => {
    const who = await person();
    const bytes = randomBytes(32);
    const one = await uploaded(who, bytes);
    const two = await uploaded(who, bytes);
    await verify.run(one.job);
    const { assetId } = await uploadOf(who.ctx, one.uploadId);
    await withCopy(app, who.ctx, assetId!);
    await verify.run(two.job);
    expect(await uploadOf(who.ctx, two.uploadId)).toMatchObject({ status: 'done', assetId });
    const own = await familyDb.run(who.ctx, (trx) =>
      trx.selectFrom('asset').select('id').where('ownerId', '=', who.user.id).execute(),
    );
    expect(own).toEqual([{ id: assetId }]);
  });

  it('uploading the turned copy of a photo in the trash leaves that photo there', async () => {
    const who = await person();
    const original = await uploaded(who, randomBytes(32));
    await verify.run(original.job);
    const old = (await uploadOf(who.ctx, original.uploadId)).assetId!;
    const copy = await withCopy(app, who.ctx, old);
    await familyDb.run(who.ctx, (trx) =>
      trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', old).execute(),
    );
    const bytes = await buffer(await storage.read(copy.keys[0]!));
    const again = await uploaded(who, bytes);
    await verify.run(again.job);
    const { assetId } = await uploadOf(who.ctx, again.uploadId);
    const own = await familyDb.run(who.ctx, (trx) =>
      trx.selectFrom('asset').select('id').where('ownerId', '=', who.user.id).execute(),
    );
    // Its uploaded file is another one: only the caller may erase it.
    expect(own.map(({ id }) => id).sort()).toEqual([old, assetId!].sort());
  });

  it('uploading a file that is in your trash purges the trashed copy', async () => {
    const who = await person();
    const bytes = randomBytes(32);
    const first = await uploaded(who, bytes);
    await verify.run(first.job);
    const old = (await uploadOf(who.ctx, first.uploadId)).assetId!;
    await familyDb.run(who.ctx, (trx) =>
      trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', old).execute(),
    );
    const again = await uploaded(who, bytes);
    await verify.run(again.job);
    const fresh = (await uploadOf(who.ctx, again.uploadId)).assetId!;
    expect(fresh).not.toBe(old);
    const assets = await assetsOn(who.ctx, first.blobId);
    expect(assets.map((a) => [a.id, a.deletedAt])).toEqual([[fresh, null]]);
    const purge = (await auditFor(who.ctx, old)).filter((e) => e.action === 'asset.purge');
    expect(purge.map((e) => e.actorId)).toEqual([who.user.id]);
    const tomb = await familyDb.run(who.ctx, (trx) =>
      trx.selectFrom('tombstone').select('entityId').where('entityId', '=', old).execute(),
    );
    expect(tomb).toHaveLength(1);
    expect(await blobsWith(who.ctx, sha256(bytes))).toHaveLength(1);
  });

  it('ends concurrent uploads of the same new bytes by two members with one blob', async () => {
    const a = await person();
    const b = await person();
    const bytes = randomBytes(48);
    const ua = await uploaded(a, bytes);
    const ub = await uploaded(b, bytes);
    await Promise.all([verify.run(ua.job), verify.run(ub.job)]);
    const blobs = await blobsWith(a.ctx, sha256(bytes));
    expect(blobs).toHaveLength(1);
    expect(await assetsOn(a.ctx, blobs[0]!.id)).toHaveLength(2);
    const loser = blobs[0]!.id === ua.blobId ? ub : ua;
    expect(await storage.head(loser.key)).toBeNull();
  });

  it('fails an upload whose bytes do not match the claimed hash', async () => {
    const who = await person();
    const victim = randomBytes(20);
    const up = await uploaded(who, randomBytes(20), sha256(victim));
    await verify.run(up.job);
    expect(await uploadOf(who.ctx, up.uploadId)).toMatchObject({
      status: 'failed',
      errorCode: 'HASH_MISMATCH',
      assetId: null,
    });
    expect(await blobsWith(who.ctx, sha256(victim))).toHaveLength(0);
    expect(await storage.head(up.key)).toBeNull();
  });

  it('fails an upload whose uploader became a viewer before the job', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(20));
    await db
      .updateTable('member')
      .set({ role: 'viewer' })
      .where('userId', '=', who.user.id)
      .execute();
    await verify.run(up.job);
    expect(await uploadOf(who.ctx, up.uploadId)).toMatchObject({
      status: 'failed',
      errorCode: 'FORBIDDEN',
    });
    expect(await storage.head(up.key)).toBeNull();
  });

  it('fails an upload whose object disappeared', async () => {
    const who = await person();
    const up = await uploaded(who, randomBytes(20));
    await storage.delete(up.key);
    await verify.run(up.job);
    expect(await uploadOf(who.ctx, up.uploadId)).toMatchObject({
      status: 'failed',
      errorCode: 'UPLOAD_MISSING',
    });
  });

  it('does nothing when run again', async () => {
    const who = await person();
    const bytes = randomBytes(20);
    const up = await uploaded(who, bytes);
    await verify.run(up.job);
    const before = await uploadOf(who.ctx, up.uploadId);
    await verify.run(up.job);
    expect(await uploadOf(who.ctx, up.uploadId)).toEqual(before);
    expect(await assetsOn(who.ctx, up.blobId)).toHaveLength(1);
    expect(await auditFor(who.ctx, before.assetId!)).toHaveLength(1);
  });
});

describe('verification through the queue', () => {
  it('reaches done in a worker-mode app', async () => {
    const { app, db, auth } = await startArchiveApp({ worker: true });
    try {
      const { familyId } = await createFamily(db);
      const user = await createMember(db, familyId, 'member');
      const client = uploadClient(app, await sessionFor(auth, db, user.id, familyId));
      const bytes = randomBytes(30);
      const answer = (
        await client
          .init({ size: 30, mime: 'image/png', sha256: sha256(bytes), originalName: 'a.png' })
          .expect(201)
      ).body as InitAnswer;
      await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
      let body: { status?: string; assetId?: string } = {};
      for (let i = 0; i < 50 && body.status !== 'done'; i++) {
        await new Promise((r) => setTimeout(r, 200));
        body = (await client.status(answer.uploadId!).expect(200)).body;
      }
      expect(body).toEqual({ status: 'done', assetId: expect.any(String) });
    } finally {
      await app.close();
    }
  }, 30_000);
});
