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
import { TranscodeVideo } from './transcode-video.js';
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

  /**
   * Uploads a fixture as `who`; verifies it, and processes it unless told not to. Uploads are
   * private; these specs are about the family's previews, so the owner shares it unless told not to.
   */
  async function asset(
    who: Awaited<ReturnType<typeof person>>,
    name: string,
    mime: string,
    o: { process?: boolean; originalName?: string; visibility?: 'private' | 'family' } = {},
  ) {
    const bytes = await readFile(fixture(name));
    const client = uploadClient(app, who.authorization);
    const answer = (
      await client
        .init({
          size: bytes.length,
          mime,
          sha256: sha256(bytes),
          originalName: o.originalName ?? name,
        })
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
    await familyDb.run(who.ctx, (trx) =>
      trx
        .updateTable('asset')
        .set({ visibility: o.visibility ?? 'family' })
        .where('id', '=', assetId!)
        .execute(),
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

  it('says a preview is not ready while processing, and serves a video poster', async () => {
    const owner = await person();
    const pending = await asset(owner, 'photo.heic', 'image/heic', { process: false });
    const notReady = await owner.get(`/assets/${pending}/thumb`).expect(404);
    // "Not ready" must not be cached like a redirect: the preview appears in seconds.
    expect(notReady.headers['cache-control'] ?? '').not.toContain('max-age=3000');
    expect((await owner.get(`/assets/${pending}/thumb`).expect(404)).body).toEqual(
      notFound('PREVIEW_NOT_READY'),
    );
    const video = await asset(owner, 'clip.mp4', 'video/mp4');
    await owner.get(`/assets/${video}/preview`).expect(302);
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
    // A deleted asset keeps only its thumbnail, for the Trash screen (trash.spec covers that).
    expect((await owner.get(`/assets/${id}/preview`).expect(404)).body).toEqual(
      notFound('NOT_FOUND'),
    );
  });

  /** A member of a family of their own: their uploads are never another test's duplicates. */
  const loner = async () => person('member', (await createFamily(db)).familyId);

  const blobOf = (who: Awaited<ReturnType<typeof person>>, id: string) =>
    familyDb.run(who.ctx, (trx) =>
      trx
        .selectFrom('asset')
        .select('blobId')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
        .then((a) => a.blobId),
    );

  it("original redirects to the bytes with the original's name", async () => {
    const owner = await loner();
    const name = 'Отпуск "2023"; №1.jpg';
    const id = await asset(owner, 'no-exif.jpg', 'image/jpeg', { originalName: name });
    const res = await owner.get(`/assets/${id}/original`).expect(302);
    const file = await fetch(res.headers['location']!);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(await readFile(fixture('no-exif.jpg')));
    const disposition = file.headers.get('content-disposition') ?? '';
    expect(disposition.startsWith('attachment;')).toBe(true);
    const star = /filename\*=UTF-8''([^;]*)/.exec(disposition)?.[1] ?? '';
    expect(decodeURIComponent(star)).toBe(name);
  });

  it('opens a PDF inline when asked, and only a PDF', async () => {
    const owner = await loner();
    const pdf = await asset(owner, 'text.pdf', 'application/pdf');
    const res = await owner.get(`/assets/${pdf}/original?inline=1`).expect(302);
    const file = await fetch(res.headers['location']!);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(file.headers.get('content-disposition')?.startsWith('inline;')).toBe(true);
    const plain = await owner.get(`/assets/${pdf}/original`).expect(302);
    const download = await fetch(plain.headers['location']!);
    expect(download.headers.get('content-disposition')?.startsWith('attachment;')).toBe(true);

    const jpeg = await asset(owner, 'no-exif.jpg', 'image/jpeg');
    const asked = await owner.get(`/assets/${jpeg}/original?inline=1`).expect(302);
    const image = await fetch(asked.headers['location']!);
    expect(image.headers.get('content-disposition')?.startsWith('attachment;')).toBe(true);
  });

  it("the original's redirect is not cached", async () => {
    const owner = await loner();
    const viewer = await person('viewer', owner.ctx.familyId);
    const id = await asset(owner, 'no-offset.jpg', 'image/jpeg');
    const res = await viewer.get(`/assets/${id}/original`).expect(302);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('video redirects to the rendition, which serves byte ranges', async () => {
    const owner = await loner();
    const id = await asset(owner, 'clip.mp4', 'video/mp4');
    await app
      .get(TranscodeVideo)
      .run({ familyId: owner.ctx.familyId, blobId: await blobOf(owner, id) });
    const res = await owner.get(`/assets/${id}/video`).expect(302);
    expect(res.headers['cache-control']).toBe('private, max-age=18000');
    expect(res.headers['location']).toContain('video_720.mp4');
    const part = await fetch(res.headers['location']!, { headers: { Range: 'bytes=0-99' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-type')).toBe('video/mp4');
    expect((await part.arrayBuffer()).byteLength).toBe(100);
  });

  it('video errors: NOT_A_VIDEO, VIDEO_NOT_READY, VIDEO_UNAVAILABLE', async () => {
    const owner = await loner();
    const photo = await asset(owner, 'no-exif.jpg', 'image/jpeg');
    expect((await owner.get(`/assets/${photo}/video`).expect(404)).body).toEqual(
      notFound('NOT_A_VIDEO'),
    );
    const unprocessed = await asset(owner, 'clip-portrait.mp4', 'video/mp4', { process: false });
    expect((await owner.get(`/assets/${unprocessed}/video`).expect(404)).body).toEqual(
      notFound('VIDEO_NOT_READY'),
    );
    await app
      .get(ProcessBlob)
      .run({ familyId: owner.ctx.familyId, blobId: await blobOf(owner, unprocessed) });
    const waiting = await owner.get(`/assets/${unprocessed}/video`).expect(404);
    expect(waiting.body).toEqual(notFound('VIDEO_NOT_READY'));
    expect(waiting.headers['cache-control'] ?? '').not.toContain('max-age');
    await familyDb.run(owner.ctx, async (trx) =>
      trx
        .updateTable('blob')
        .set({ videoError: 'CORRUPT_FILE' })
        .where('id', '=', await blobOf(owner, unprocessed))
        .execute(),
    );
    expect((await owner.get(`/assets/${unprocessed}/video`).expect(404)).body).toEqual(
      notFound('VIDEO_UNAVAILABLE'),
    );
  });

  it('original and video are NOT_FOUND for assets the caller cannot see', async () => {
    const owner = await loner();
    const other = await person('member', owner.ctx.familyId);
    const id = await asset(owner, 'clip.mp4', 'video/mp4', { process: false });
    await setVisibility(owner, id, 'private');
    const stranger = await person('member', (await createFamily(db)).familyId);
    for (const route of ['original', 'video']) {
      expect((await other.get(`/assets/${id}/${route}`).expect(404)).body).toEqual(
        notFound('NOT_FOUND'),
      );
      expect((await stranger.get(`/assets/${id}/${route}`).expect(404)).body).toEqual(
        notFound('NOT_FOUND'),
      );
      expect((await owner.get(`/assets/not-a-uuid/${route}`).expect(404)).body).toEqual(
        notFound('NOT_FOUND'),
      );
    }
  });
});
