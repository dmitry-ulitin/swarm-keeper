// Test helpers for the archive routes: an app with storage, jobs and assets, and an upload client.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, createFamily, sessionFor, startAuthApp } from '../identity/testing.js';
import { JobsModule } from '../jobs/index.js';
import {
  BLOB_STORAGE,
  type BlobStorage,
  StorageModule,
  blobKey,
  derivativeKey,
} from '../storage/index.js';
import { AssetsModule } from './assets.module.js';
import type { Person } from './people.testing.js';
import { VerifyUpload } from './verify-upload.js';

export async function startArchiveApp(
  options: { worker?: boolean } = {},
): Promise<{ app: INestApplication; db: Database; auth: Auth }> {
  return startAuthApp([], {
    imports: [StorageModule, JobsModule.forRoot({ worker: options.worker ?? false }), AssetsModule],
  });
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export interface InitAnswer {
  status: 'exists' | 'upload';
  assetId?: string;
  uploadId?: string;
  partSize?: number;
  parts?: { partNumber: number; url: string }[];
}

/** A client of the upload routes for one session. */
export function uploadClient(app: INestApplication, authorization: string) {
  const call = (method: 'get' | 'post', path: string) => {
    const server = request(app.getHttpServer());
    return (method === 'get' ? server.get(path) : server.post(path))
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp());
  };
  return {
    init: (body: object) => call('post', '/uploads').send(body),
    parts: (id: string, partNumbers: number[]) =>
      call('post', `/uploads/${id}/parts`).send({ partNumbers }),
    complete: (id: string, parts?: { partNumber: number; etag: string }[]) =>
      call('post', `/uploads/${id}/complete`).send(parts ? { parts } : {}),
    status: (id: string) => call('get', `/uploads/${id}`),
    get: (path: string) => call('get', path),
  };
}

/**
 * PUTs each slice of `bytes` to its presigned part URL; returns the ETags for complete.
 * The content type was given at init; parts carry none.
 */
export async function putParts(
  bytes: Uint8Array,
  answer: InitAnswer,
): Promise<{ partNumber: number; etag: string }[]> {
  const out = [];
  for (const part of answer.parts ?? []) {
    const start = (part.partNumber - 1) * (answer.partSize ?? 0);
    const res = await fetch(part.url, {
      method: 'PUT',
      body: bytes.subarray(start, start + (answer.partSize ?? 0)),
    });
    if (!res.ok) {
      throw new Error(`PUT part ${part.partNumber}: ${res.status} ${await res.text()}`);
    }
    out.push({ partNumber: part.partNumber, etag: res.headers.get('etag') ?? '' });
  }
  return out;
}

/** Uploads a fixture as `who` and verifies it: an asset in `processing`. */
export async function uploadAs(
  app: INestApplication,
  who: Pick<Person, 'ctx' | 'post'>,
  name: string,
  mime: string,
): Promise<{ id: string; blobId: string; bytes: Buffer }> {
  const bytes = await readFile(fixture(name));
  const answer = (
    await who
      .post('/uploads', { size: bytes.length, mime, sha256: sha256(bytes), originalName: name })
      .expect(201)
  ).body as InitAnswer;
  const parts = await putParts(bytes, answer);
  await who.post(`/uploads/${answer.uploadId!}/complete`, { parts }).expect(202);
  await app.get(VerifyUpload).run({ ...who.ctx, uploadId: answer.uploadId! });
  const upload = await app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['blobId', 'assetId'])
        .where('id', '=', answer.uploadId!)
        .executeTakeFirstOrThrow(),
    );
  return { id: upload.assetId!, blobId: upload.blobId, bytes };
}

/** Absolute path of a committed media fixture (`apps/api/test/fixtures`). */
export function fixture(name: string): string {
  return fileURLToPath(new URL(`../../../test/fixtures/${name}`, import.meta.url));
}

/**
 * Uploads a fixture, or these bytes, into a fresh family and verifies it: an asset in `processing`, with the job
 * that processes its blob.
 */
export async function storedFixture(
  app: INestApplication,
  db: Database,
  auth: Auth,
  file: string | Uint8Array,
  mime: string,
  extra: Record<string, unknown> = {},
) {
  const family = await createFamily(db);
  const ctx: FamilyContext = { familyId: family.familyId, userId: family.ownerId };
  const client = uploadClient(app, await sessionFor(auth, db, family.ownerId, family.familyId));
  const bytes = typeof file === 'string' ? await readFile(fixture(file)) : file;
  const name = typeof file === 'string' ? file : 'file';
  const answer = (
    await client
      .init({ size: bytes.length, mime, sha256: sha256(bytes), originalName: name, ...extra })
      .expect(201)
  ).body as InitAnswer;
  await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
  await app
    .get(VerifyUpload)
    .run({ familyId: ctx.familyId, userId: ctx.userId, uploadId: answer.uploadId! });
  const upload = await app
    .get(FamilyDb)
    .run(ctx, (trx) =>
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
    client,
  };
}

/**
 * Shows a corrected copy of an asset's picture (A8c) without making one: its rows as the job
 * leaves them, and small objects under its keys. The asset's own blob becomes the uploaded one.
 */
export async function withCopy(
  app: INestApplication,
  ctx: FamilyContext,
  assetId: string,
  turn: 90 | 180 | 270 = 90,
): Promise<{ copyId: string; sha256: string; keys: string[] }> {
  const copyId = randomUUID();
  const storage = app.get<BlobStorage>(BLOB_STORAGE);
  const bytes = randomBytes(20);
  const key = blobKey(ctx.familyId, copyId);
  const kinds = ['thumb_256', 'thumb_512', 'preview_1440'] as const;
  const keys = [key, ...kinds.map((kind) => derivativeKey(ctx.familyId, copyId, kind))];
  for (const one of keys) await storage.put(one, bytes, 'image/jpeg');
  await app.get(FamilyDb).run(ctx, async (trx) => {
    const was = await trx
      .selectFrom('asset')
      .innerJoin('blob', 'blob.id', 'asset.blobId')
      .select(['blob.id', 'blob.width', 'blob.height'])
      .where('asset.id', '=', assetId)
      .executeTakeFirstOrThrow();
    const [width, height] = turn === 180 ? [was.width, was.height] : [was.height, was.width];
    await trx
      .insertInto('blob')
      .values({
        ...{ id: copyId, familyId: ctx.familyId, sha256: sha256(bytes), size: bytes.length },
        ...{ mime: 'image/jpeg', storageKey: key, width, height, processingStatus: 'ready' },
      })
      .execute();
    await trx
      .insertInto('blobDerivative')
      .values(
        kinds.map((kind, n) => ({
          ...{ familyId: ctx.familyId, blobId: copyId, kind, storageKey: keys[n + 1]! },
          ...{ mime: 'image/webp', size: bytes.length, width: 1, height: 1 },
        })),
      )
      .execute();
    await trx
      .updateTable('asset')
      .set({
        blobId: copyId,
        originalBlobId: was.id,
        edits: JSON.stringify({ turn }),
        pictureVersion: 1,
      })
      .where('id', '=', assetId)
      .execute();
  });
  return { copyId, sha256: sha256(bytes), keys };
}
