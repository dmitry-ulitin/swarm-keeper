import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily, createMember, sessionFor } from '../identity/testing.js';
import { VERIFY_UPLOAD } from './jobs.js';
import { type InitAnswer, putParts, sha256, startArchiveApp, uploadClient } from './testing.js';

const MiB = 1024 * 1024;

// Real routes, Postgres and Garage (pnpm infra:up).
describe('upload routes', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let familyId: string;
  let member: { id: string };
  let client: ReturnType<typeof uploadClient>;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    ({ familyId } = await createFamily(db));
    member = await createMember(db, familyId, 'member');
    client = uploadClient(app, await sessionFor(auth, db, member.id, familyId));
  });
  afterAll(() => app.close());

  const ctx = (): FamilyContext => ({ familyId, userId: member.id });
  const photo = (bytes: Uint8Array) => ({
    size: bytes.length,
    mime: 'image/jpeg',
    sha256: sha256(bytes),
    originalName: 'IMG_0001.JPG',
  });
  const uploadRow = (id: string) =>
    familyDb.run(ctx(), (trx) =>
      trx.selectFrom('upload').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
    );
  const jobsFor = async (uploadId: string) =>
    (
      await sql<{
        data: unknown;
      }>`select data from pgboss.job where name = ${VERIFY_UPLOAD} and data->>'uploadId' = ${uploadId}`.execute(
        db,
      )
    ).rows.map((r) => r.data);

  it('takes a small file in a single PUT and queues its verification', async () => {
    const bytes = randomBytes(1000);
    const init = await client.init(photo(bytes)).expect(201);
    const answer = init.body as InitAnswer;
    expect(answer).toMatchObject({ status: 'upload', partSize: 16 * MiB });
    expect(answer.parts).toHaveLength(1);
    await putParts(bytes, answer, 'image/jpeg');

    const done = await client.complete(answer.uploadId!).expect(202);
    expect(done.body).toEqual({ status: 'verifying' });
    expect(await jobsFor(answer.uploadId!)).toEqual([
      { familyId, userId: member.id, uploadId: answer.uploadId },
    ]);
    const row = await uploadRow(answer.uploadId!);
    expect(row).toMatchObject({ status: 'verifying', multipartUploadId: null, ownerId: member.id });
  });

  it('takes a larger file in parts', async () => {
    const bytes = randomBytes(17 * MiB);
    const answer = (await client.init({ ...photo(bytes), mime: 'video/mp4' }).expect(201))
      .body as InitAnswer;
    expect(answer.parts?.map((p) => p.partNumber)).toEqual([1, 2]);
    const parts = await putParts(bytes, answer, 'video/mp4');
    await client.complete(answer.uploadId!, parts).expect(202);
    expect((await uploadRow(answer.uploadId!)).status).toBe('verifying');
  });

  it('answers a second complete with the current status and queues one job', async () => {
    const bytes = randomBytes(10);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    await putParts(bytes, answer, 'image/jpeg');
    await client.complete(answer.uploadId!).expect(202);
    const again = await client.complete(answer.uploadId!).expect(200);
    expect(again.body).toEqual({ status: 'verifying' });
    expect(await jobsFor(answer.uploadId!)).toHaveLength(1);
  });

  it('refuses complete before the bytes arrived, and keeps the upload pending', async () => {
    const bytes = randomBytes(10);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    const res = await client.complete(answer.uploadId!).expect(409);
    expect(res.body).toEqual({ code: 'UPLOAD_INCOMPLETE', params: {} });
    expect((await uploadRow(answer.uploadId!)).status).toBe('pending');
  });

  it('refuses complete with a wrong ETag', async () => {
    const bytes = randomBytes(17 * MiB);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    const parts = await putParts(bytes, answer, 'image/jpeg');
    const res = await client
      .complete(answer.uploadId!, [parts[0]!, { partNumber: 2, etag: '"0000"' }])
      .expect(409);
    expect(res.body).toEqual({ code: 'UPLOAD_INCOMPLETE', params: {} });
    expect((await uploadRow(answer.uploadId!)).status).toBe('pending');
    await client.complete(answer.uploadId!, parts).expect(202);
  });

  it('requires the parts list for a multipart upload', async () => {
    const bytes = randomBytes(17 * MiB);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    const res = await client.complete(answer.uploadId!).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'parts' } });
  });

  it('issues fresh part URLs and counts it as activity', async () => {
    const bytes = randomBytes(17 * MiB);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    await familyDb.run(ctx(), (trx) =>
      trx
        .updateTable('upload')
        .set({ lastActivityAt: new Date(Date.now() - 60 * 60 * 1000) })
        .where('id', '=', answer.uploadId!)
        .execute(),
    );
    const res = await client.parts(answer.uploadId!, [2]).expect(200);
    expect(res.body.parts).toEqual([
      { partNumber: 2, url: expect.stringContaining('partNumber=2') },
    ]);
    const row = await uploadRow(answer.uploadId!);
    expect(Date.now() - row.lastActivityAt.getTime()).toBeLessThan(60_000);
    await client.parts(answer.uploadId!, [3]).expect(400);
  });

  it('shows the status to the uploader only', async () => {
    const bytes = randomBytes(10);
    const answer = (await client.init(photo(bytes)).expect(201)).body as InitAnswer;
    expect((await client.status(answer.uploadId!).expect(200)).body).toEqual({
      status: 'pending',
    });
    const other = await createMember(db, familyId, 'member');
    const otherClient = uploadClient(app, await sessionFor(auth, db, other.id, familyId));
    await otherClient.status(answer.uploadId!).expect(404);
    await otherClient.complete(answer.uploadId!).expect(404);
    await otherClient.parts(answer.uploadId!, [1]).expect(404);
    await client.status('01900000-0000-7000-8000-000000000000').expect(404);
    await client.status('not-a-uuid').expect(404);
  });

  it('answers "exists" for bytes the family already has, creating nothing', async () => {
    const bytes = randomBytes(10);
    const assetId = await familyDb.run(ctx(), async (trx) => {
      const blob = await trx
        .insertInto('blob')
        .values({ familyId, sha256: sha256(bytes), size: 10, mime: 'image/jpeg', storageKey: 'k' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const owner = await createMember(db, familyId, 'member');
      return (
        await trx
          .insertInto('asset')
          .values({
            familyId,
            ownerId: owner.id,
            blobId: blob.id,
            kind: 'photo',
            originalName: 'x',
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    });
    const uploadsBefore = await familyDb.run(ctx(), (trx) =>
      trx.selectFrom('upload').select('id').execute(),
    );
    const res = await client.init(photo(bytes)).expect(200);
    expect(res.body).toEqual({ status: 'exists', assetId });
    const uploadsAfter = await familyDb.run(ctx(), (trx) =>
      trx.selectFrom('upload').select('id').execute(),
    );
    expect(uploadsAfter).toHaveLength(uploadsBefore.length);
  });

  it('validates the request', async () => {
    const res = await client
      .init({ ...photo(randomBytes(1)), mime: 'application/pdf' })
      .expect(415);
    expect(res.body).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE', params: {} });
  });
});
