import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, createFamily, createMember, sessionFor } from '../identity/testing.js';
import { startArchiveApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let familyDb: FamilyDb;

type Person = Awaited<ReturnType<ReturnType<typeof family>['person']>>;

/** A fresh family; `person` adds a member with a session. */
function family(familyId: Promise<string>) {
  const person = async (role = 'member') => {
    const id = await familyId;
    const user = await createMember(db, id, role);
    const authorization = await sessionFor(auth, db, user.id, id);
    const ctx: FamilyContext = { familyId: id, userId: user.id };
    const get = (path: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', authorization)
        .set('x-forwarded-for', clientIp());
    return { ctx, name: user.email, get };
  };
  return { person };
}

const newFamily = () => family(createFamily(db).then((f) => f.familyId));

interface Seed {
  kind?: 'photo' | 'video';
  mime?: string;
  takenAtLocal?: string | null;
  takenAtOffset?: number | null;
  createdAt?: string;
  visibility?: 'private' | 'family';
  deleted?: boolean;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  size?: number;
  name?: string;
  camera?: { make: string | null; model: string | null; lens: string | null };
  videoError?: string;
  failed?: boolean;
}

/** A blob and an asset straight into the database, as `who`; returns the asset and blob ids. */
async function seed(who: Person, o: Seed = {}): Promise<{ id: string; blobId: string }> {
  return familyDb.run(who.ctx, async (trx) => {
    const blob = await trx
      .insertInto('blob')
      .values({
        familyId: who.ctx.familyId,
        sha256: randomBytes(32).toString('hex'),
        size: o.size ?? 10,
        mime: o.mime ?? (o.kind === 'video' ? 'video/mp4' : 'image/jpeg'),
        storageKey: `test/${randomUUID()}`,
        width: o.width ?? null,
        height: o.height ?? null,
        durationMs: o.durationMs ?? null,
        processingStatus: o.failed ? 'failed' : 'ready',
        videoError: o.videoError ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (o.camera) {
      await trx
        .insertInto('photoMeta')
        .values({
          blobId: blob.id,
          familyId: who.ctx.familyId,
          cameraMake: o.camera.make,
          cameraModel: o.camera.model,
          lens: o.camera.lens,
          raw: '{}',
        })
        .execute();
    }
    const asset = await trx
      .insertInto('asset')
      .values({
        familyId: who.ctx.familyId,
        ownerId: who.ctx.userId,
        blobId: blob.id,
        kind: o.kind ?? 'photo',
        originalName: o.name ?? 'a.jpg',
        takenAtLocal: o.takenAtLocal ?? null,
        takenAtOffset: o.takenAtOffset ?? null,
        status: o.failed ? 'failed' : 'ready',
        visibility: o.visibility ?? 'family',
        ...(o.createdAt && { createdAt: o.createdAt }),
        ...(o.deleted && { deletedAt: new Date() }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: asset.id, blobId: blob.id };
  });
}

const notFound = { code: 'NOT_FOUND', params: {} };

describe('asset details and neighbors', () => {
  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
  });
  afterAll(() => app.close());

  it('details of a photo carry camera, size, file and uploader', async () => {
    const owner = await newFamily().person();
    const { id } = await seed(owner, {
      name: 'Отпуск.jpg',
      size: 2_400_000,
      width: 4032,
      height: 3024,
      takenAtLocal: '2023-07-14 18:05:09',
      takenAtOffset: 180,
      camera: { make: 'Apple', model: 'iPhone 15', lens: 'back camera' },
    });
    const body = (await owner.get(`/assets/${id}/details`).expect(200)).body;
    expect(body).toMatchObject({
      id,
      kind: 'photo',
      originalName: 'Отпуск.jpg',
      takenAt: { local: '2023-07-14T18:05:09.000', offset: 180 },
      fileModifiedAt: null,
      uploadedBy: { name: owner.name },
      mime: 'image/jpeg',
      size: 2_400_000,
      width: 4032,
      height: 3024,
      durationMs: null,
      camera: { make: 'Apple', model: 'iPhone 15', lens: 'back camera' },
      video: null,
    });
    expect(Number.isNaN(Date.parse(body.uploadedAt))).toBe(false);
  });

  it('details omit camera when none is known', async () => {
    const owner = await newFamily().person();
    const bare = await seed(owner);
    const empty = await seed(owner, { camera: { make: null, model: null, lens: null } });
    for (const { id } of [bare, empty]) {
      const body = (await owner.get(`/assets/${id}/details`).expect(200)).body;
      expect(body.camera).toBeNull();
      expect(body.takenAt).toBeNull();
    }
  });

  it('details give uploadedBy null when the uploader is gone', async () => {
    const f = newFamily();
    const owner = await f.person();
    const other = await f.person();
    const { id } = await seed(owner);
    await familyDb.run(owner.ctx, (trx) =>
      trx.updateTable('asset').set({ ownerId: null }).where('id', '=', id).execute(),
    );
    expect((await other.get(`/assets/${id}/details`).expect(200)).body.uploadedBy).toBeNull();
  });

  it('details of a video report its rendition status', async () => {
    const owner = await newFamily().person();
    const { id, blobId } = await seed(owner, { kind: 'video', durationMs: 1000 });
    const status = async () =>
      (await owner.get(`/assets/${id}/details`).expect(200)).body.video.status;
    expect(await status()).toBe('processing');
    await familyDb.run(owner.ctx, (trx) =>
      trx
        .insertInto('blobDerivative')
        .values({
          familyId: owner.ctx.familyId,
          blobId,
          kind: 'video_720',
          storageKey: 'v',
          mime: 'video/mp4',
          size: 1,
          width: 2,
          height: 2,
        })
        .execute(),
    );
    expect(await status()).toBe('ready');
    const broken = await seed(owner, { kind: 'video', videoError: 'CORRUPT_FILE' });
    expect((await owner.get(`/assets/${broken.id}/details`).expect(200)).body.video).toEqual({
      status: 'failed',
    });
  });

  it('details report a video whose processing failed as failed, not processing', async () => {
    const owner = await newFamily().person();
    const { id } = await seed(owner, { kind: 'video', failed: true });
    expect((await owner.get(`/assets/${id}/details`).expect(200)).body.video).toEqual({
      status: 'failed',
    });
  });

  it('neighbors follow timeline order and are null at the ends', async () => {
    const owner = await newFamily().person();
    const old = await seed(owner, { takenAtLocal: '2020-01-01 10:00:00' });
    const mid = await seed(owner, { takenAtLocal: '2021-01-01 10:00:00', kind: 'video' });
    const recent = await seed(owner, { takenAtLocal: '2022-01-01 10:00:00' });
    const of = async (id: string) => (await owner.get(`/assets/${id}/neighbors`).expect(200)).body;
    expect(await of(recent.id)).toEqual({ previous: null, next: mid.id });
    expect(await of(mid.id)).toEqual({ previous: recent.id, next: old.id });
    expect(await of(old.id)).toEqual({ previous: mid.id, next: null });
  });

  it('neighbors never repeat or skip across equal sort keys', async () => {
    const owner = await newFamily().person();
    const same = '2023-05-05 12:00:00';
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await seed(owner, { takenAtLocal: same })).id);
    }
    // Timeline order: sort_at desc, then id desc.
    const order = [...ids].sort().reverse();
    const walked = [order[0]!];
    let next: string | null = order[0]!;
    while (next) {
      const body: { next: string | null } = (
        await owner.get(`/assets/${next}/neighbors`).expect(200)
      ).body;
      next = body.next;
      if (next) {
        expect((await owner.get(`/assets/${next}/neighbors`).expect(200)).body.previous).toBe(
          walked[walked.length - 1],
        );
        walked.push(next);
      }
    }
    expect(walked).toEqual(order);
  });

  it("neighbors skip another member's private assets and deleted ones", async () => {
    const f = newFamily();
    const owner = await f.person();
    const other = await f.person();
    const a = await seed(owner, { takenAtLocal: '2020-01-01 10:00:00' });
    await seed(other, { takenAtLocal: '2020-06-01 10:00:00', visibility: 'private' });
    await seed(owner, { takenAtLocal: '2020-07-01 10:00:00', deleted: true });
    const b = await seed(owner, { takenAtLocal: '2021-01-01 10:00:00' });
    expect((await owner.get(`/assets/${b.id}/neighbors`).expect(200)).body).toEqual({
      previous: null,
      next: a.id,
    });
  });

  it("another member's private asset, another family's and a deleted one are NOT_FOUND", async () => {
    const f = newFamily();
    const owner = await f.person();
    const other = await f.person();
    const stranger = await newFamily().person();
    const secret = await seed(other, { visibility: 'private' });
    const gone = await seed(owner, { deleted: true });
    const mine = await seed(owner);
    for (const route of ['details', 'neighbors']) {
      expect((await owner.get(`/assets/${secret.id}/${route}`).expect(404)).body).toEqual(notFound);
      expect((await owner.get(`/assets/${gone.id}/${route}`).expect(404)).body).toEqual(notFound);
      expect((await stranger.get(`/assets/${mine.id}/${route}`).expect(404)).body).toEqual(
        notFound,
      );
      expect((await owner.get(`/assets/not-a-uuid/${route}`).expect(404)).body).toEqual(notFound);
    }
  });

  it('a viewer may read both', async () => {
    const f = newFamily();
    const owner = await f.person();
    const viewer = await f.person('viewer');
    const { id } = await seed(owner);
    await viewer.get(`/assets/${id}/details`).expect(200);
    await viewer.get(`/assets/${id}/neighbors`).expect(200);
  });
});
