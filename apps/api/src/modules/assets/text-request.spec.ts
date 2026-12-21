import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { EXTRACT_TEXT } from './jobs.js';
import { type Person, peopleKit } from './people.testing.js';
import { ProcessBlob } from './process-blob.js';
import { TextSafetyNet } from './text-safety-net.js';
import { type InitAnswer, fixture, putParts, sha256, startArchiveApp } from './testing.js';
import { VerifyUpload } from './verify-upload.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const DAY = 24 * 60 * 60 * 1000;

/** Uploads and verifies a fixture as `who`; returns the asset and blob. */
async function upload(who: Person, name: string, mime: string, kind?: 'document') {
  const bytes = await readFile(fixture(name));
  const answer = (
    await who
      .post('/uploads', {
        size: bytes.length,
        mime,
        sha256: sha256(bytes),
        originalName: name,
        kind,
      })
      .expect(201)
  ).body as InitAnswer;
  await who
    .post(`/uploads/${answer.uploadId!}/complete`, { parts: await putParts(bytes, answer) })
    .expect(202);
  await app.get(VerifyUpload).run({ ...who.ctx, uploadId: answer.uploadId! });
  // The asset's blob: a duplicate upload keeps its reserved id, the asset points at the bytes.
  return app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('upload')
        .innerJoin('asset', 'asset.id', 'upload.assetId')
        .select(['asset.id as assetId', 'asset.blobId'])
        .where('upload.id', '=', answer.uploadId!)
        .executeTakeFirstOrThrow(),
    );
}

const process = (who: Person, blobId: string) =>
  app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId });

const textOf = (who: Person, blobId: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select(['textStatus', 'textError', 'textRequestedAt'])
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
    );

const jobsFor = async (blobId: string) =>
  (
    await sql<{ data: unknown }>`select data from pgboss.job
      where name = ${EXTRACT_TEXT} and data->>'blobId' = ${blobId}`.execute(db)
  ).rows.map((r) => r.data);

const setText = (who: Person, blobId: string, values: Record<string, unknown>) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) => trx.updateTable('blob').set(values).where('id', '=', blobId).execute());

describe('asking for a document’s text', () => {
  it('processing a blob with a document on it asks for its text', async () => {
    const a = await newFamily().person();
    const doc = await upload(a, 'text.pdf', 'application/pdf');
    expect((await textOf(a, doc.blobId)).textStatus).toBeNull();
    await process(a, doc.blobId);
    const text = await textOf(a, doc.blobId);
    expect(text.textStatus).toBe('pending');
    expect(text.textRequestedAt).toBeInstanceOf(Date);
    expect(await jobsFor(doc.blobId)).toEqual([{ familyId: a.ctx.familyId, blobId: doc.blobId }]);
  });

  it('processing a blob with only photos on it does not', async () => {
    const a = await newFamily().person();
    const photo = await upload(a, 'no-exif.jpg', 'image/jpeg');
    await process(a, photo.blobId);
    expect((await textOf(a, photo.blobId)).textStatus).toBeNull();
    expect(await jobsFor(photo.blobId)).toEqual([]);
  });

  it('a document upload of bytes already processed asks for their text', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const photo = await upload(a, 'no-offset.jpg', 'image/jpeg');
    await process(a, photo.blobId);
    expect((await textOf(a, photo.blobId)).textStatus).toBeNull();
    const doc = await upload(b, 'no-offset.jpg', 'image/jpeg', 'document');
    expect(doc.blobId).toBe(photo.blobId);
    expect((await textOf(a, photo.blobId)).textStatus).toBe('pending');
    expect(await jobsFor(photo.blobId)).toHaveLength(1);
  });

  it('Make a document asks once; Move to photos and back asks nothing new', async () => {
    const a = await newFamily().person();
    const photo = await seed(a);
    await a.post('/assets/kind', { ids: [photo.id], kind: 'document' }).expect(200);
    expect((await textOf(a, photo.blobId)).textStatus).toBe('pending');
    expect(await jobsFor(photo.blobId)).toHaveLength(1);
    await setText(a, photo.blobId, { textStatus: 'ready' });
    await a.post('/assets/kind', { ids: [photo.id], kind: 'photo' }).expect(200);
    await a.post('/assets/kind', { ids: [photo.id], kind: 'document' }).expect(200);
    expect((await textOf(a, photo.blobId)).textStatus).toBe('ready');
    expect(await jobsFor(photo.blobId)).toHaveLength(1);
  });
});

describe('TextSafetyNet', () => {
  const now = new Date();

  it('backfills ready documents and leaves photos, trashed and unprocessed ones alone', async () => {
    const a = await newFamily().person();
    const doc = await seed(a, { kind: 'document', mime: 'application/pdf' });
    const photo = await seed(a);
    const trashed = await seed(a, { kind: 'document', deleted: true });
    const broken = await seed(a, { kind: 'document', failed: true });
    await app.get(TextSafetyNet).run(now);
    expect((await textOf(a, doc.blobId)).textStatus).toBe('pending');
    expect(await jobsFor(doc.blobId)).toHaveLength(1);
    for (const other of [photo, trashed, broken]) {
      expect((await textOf(a, other.blobId)).textStatus).toBeNull();
      expect(await jobsFor(other.blobId)).toEqual([]);
    }
  });

  it('re-queues a pending blob that lost its job, and does not queue twice while one waits', async () => {
    const a = await newFamily().person();
    const lost = await seed(a, { kind: 'document' });
    const waiting = await seed(a, { kind: 'document' });
    await setText(a, lost.blobId, { textStatus: 'pending', textRequestedAt: now });
    await setText(a, waiting.blobId, { textStatus: 'pending', textRequestedAt: now });
    await app
      .get(FamilyDb)
      .run(a.ctx, (trx) =>
        app.get(JobsService).send(trx, EXTRACT_TEXT, { ...a.ctx, blobId: waiting.blobId }),
      );
    await app.get(TextSafetyNet).run(now);
    expect(await jobsFor(lost.blobId)).toHaveLength(1);
    expect(await jobsFor(waiting.blobId)).toHaveLength(1);
    await app.get(TextSafetyNet).run(now);
    expect(await jobsFor(lost.blobId)).toHaveLength(1);
  });

  it('gives up after 3 days', async () => {
    const a = await newFamily().person();
    const old = await seed(a, { kind: 'document' });
    const young = await seed(a, { kind: 'document' });
    await setText(a, old.blobId, {
      textStatus: 'pending',
      textRequestedAt: new Date(now.getTime() - 3 * DAY - 60_000),
    });
    await setText(a, young.blobId, {
      textStatus: 'pending',
      textRequestedAt: new Date(now.getTime() - 3 * DAY + 60_000),
    });
    await app.get(TextSafetyNet).run(now);
    expect(await textOf(a, old.blobId)).toMatchObject({
      textStatus: 'failed',
      textError: 'TEXT_FAILED',
    });
    expect(await jobsFor(old.blobId)).toEqual([]);
    expect((await textOf(a, young.blobId)).textStatus).toBe('pending');
    expect(await jobsFor(young.blobId)).toHaveLength(1);
  });

  it('never gives up on text whose job still waits in the queue (a long backlog)', async () => {
    const a = await newFamily().person();
    const waiting = await seed(a, { kind: 'document' });
    await setText(a, waiting.blobId, { textStatus: 'pending', textRequestedAt: now });
    await app.get(TextSafetyNet).run(now);
    expect(await jobsFor(waiting.blobId)).toHaveLength(1);
    // Five days on, its job still waits behind others: it stays pending, and is not queued twice.
    await app.get(TextSafetyNet).run(new Date(now.getTime() + 5 * DAY));
    expect((await textOf(a, waiting.blobId)).textStatus).toBe('pending');
    expect(await jobsFor(waiting.blobId)).toHaveLength(1);
  });
});
