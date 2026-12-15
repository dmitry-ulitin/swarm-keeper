import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, createFamily, createMember, sessionFor } from '../identity/testing.js';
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

describe('preview routes', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;
  let familyId: string;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
    ({ familyId } = await createFamily(db));
  });
  afterAll(() => app.close());

  async function person(role = 'member', family = familyId) {
    const user = await createMember(db, family, role);
    const authorization = await sessionFor(auth, db, user.id, family);
    const ctx: FamilyContext = { familyId: family, userId: user.id };
    const get = (path: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', authorization)
        .set('x-forwarded-for', clientIp());
    return { ctx, authorization, get };
  }

  /** Uploads a fixture as `who`; verifies it, and processes it unless told not to. */
  async function asset(
    who: Awaited<ReturnType<typeof person>>,
    name: string,
    mime: string,
    o: { process?: boolean } = {},
  ) {
    const bytes = await readFile(fixture(name));
    const client = uploadClient(app, who.authorization);
    const answer = (
      await client
        .init({ size: bytes.length, mime, sha256: sha256(bytes), originalName: name })
        .expect(201)
    ).body as InitAnswer;
    await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
    await app.get(VerifyUpload).run({ ...who.ctx, uploadId: answer.uploadId! });
    const { assetId, blobId } = await familyDb.run(who.ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['assetId', 'blobId'])
        .where('id', '=', answer.uploadId!)
        .executeTakeFirstOrThrow(),
    );
    if (o.process !== false) {
      await app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId });
    }
    return assetId!;
  }

  const setVisibility = (who: Awaited<ReturnType<typeof person>>, id: string, visibility: string) =>
    familyDb.run(who.ctx, (trx) =>
      trx.updateTable('asset').set({ visibility }).where('id', '=', id).execute(),
    );
  const notFound = (code: string) => ({ code, params: {} });

  it('redirects to a presigned WebP that the browser may cache for good', async () => {
    const owner = await person();
    const id = await asset(owner, 'exif-orient6.jpg', 'image/jpeg');
    const res = await owner.get(`/assets/${id}/thumb?size=512`).expect(302);
    expect(res.headers['cache-control']).toBe('private, max-age=3000');
    expect(res.headers['location']).toContain('thumb_512.webp');
    const image = await fetch(res.headers['location']!);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/webp');
    expect(image.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');

    const small = await owner.get(`/assets/${id}/thumb`).expect(302);
    expect(small.headers['location']).toContain('thumb_256.webp');
    const preview = await owner.get(`/assets/${id}/preview`).expect(302);
    expect(preview.headers['location']).toContain('preview_1440.webp');
  });

  it('lets a viewer see previews', async () => {
    const owner = await person();
    const viewer = await person('viewer');
    const id = await asset(owner, 'no-exif.jpg', 'image/jpeg');
    await viewer.get(`/assets/${id}/thumb`).expect(302);
  });

  it('rejects a size other than 256 or 512', async () => {
    const owner = await person();
    const res = await owner.get('/assets/0193b2f0-0000-7000-8000-000000000000/thumb?size=1024');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'size' } });
  });

  it('hides a private asset from everyone but its owner, even when others share its bytes', async () => {
    const owner = await person();
    const other = await person();
    const viewer = await person('viewer');
    const mine = await asset(owner, 'screenshot.png', 'image/png');
    await setVisibility(owner, mine, 'private');
    const theirs = await asset(other, 'screenshot.png', 'image/png', { process: false });

    expect((await other.get(`/assets/${mine}/thumb`).expect(404)).body).toEqual(
      notFound('NOT_FOUND'),
    );
    expect((await viewer.get(`/assets/${mine}/preview`).expect(404)).body).toEqual(
      notFound('NOT_FOUND'),
    );
    await owner.get(`/assets/${mine}/thumb`).expect(302);
    // The second owner's family-visible asset on the same, already processed bytes.
    await viewer.get(`/assets/${theirs}/thumb`).expect(302);
  });

  it('answers another family as if the asset did not exist', async () => {
    const owner = await person();
    const id = await asset(owner, 'no-offset.jpg', 'image/jpeg');
    const elsewhere = await createFamily(db);
    const stranger = await person('member', elsewhere.familyId);
    expect((await stranger.get(`/assets/${id}/thumb`).expect(404)).body).toEqual(
      notFound('NOT_FOUND'),
    );
  });

  it('says a preview is not ready while processing, and unavailable for a video', async () => {
    const owner = await person();
    const pending = await asset(owner, 'photo.heic', 'image/heic', { process: false });
    const notReady = await owner.get(`/assets/${pending}/thumb`).expect(404);
    // "Not ready" must not be cached like a redirect: the preview appears in seconds.
    expect(notReady.headers['cache-control'] ?? '').not.toContain('max-age=3000');
    expect((await owner.get(`/assets/${pending}/thumb`).expect(404)).body).toEqual(
      notFound('PREVIEW_NOT_READY'),
    );
    const video = await asset(owner, 'clip.mp4', 'video/mp4');
    expect((await owner.get(`/assets/${video}/preview`).expect(404)).body).toEqual(
      notFound('PREVIEW_UNAVAILABLE'),
    );
  });

  it('says a preview is unavailable for a file that failed', async () => {
    const owner = await person();
    const broken = await asset(owner, 'corrupt.jpg', 'image/jpeg');
    expect((await owner.get(`/assets/${broken}/thumb`).expect(404)).body).toEqual(
      notFound('PREVIEW_UNAVAILABLE'),
    );
  });

  it('answers an unknown, malformed or deleted asset with NOT_FOUND', async () => {
    const owner = await person();
    for (const id of ['0193b2f0-0000-7000-8000-000000000000', 'not-a-uuid']) {
      expect((await owner.get(`/assets/${id}/thumb`).expect(404)).body).toEqual(
        notFound('NOT_FOUND'),
      );
    }
    const id = await asset(owner, 'raw.dng', 'image/x-adobe-dng');
    await familyDb.run(owner.ctx, (trx) =>
      trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', id).execute(),
    );
    expect((await owner.get(`/assets/${id}/thumb`).expect(404)).body).toEqual(
      notFound('NOT_FOUND'),
    );
  });
});
