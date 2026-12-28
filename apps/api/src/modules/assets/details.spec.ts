import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { peopleKit } from './people.testing.js';
import { startArchiveApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
let familyDb: FamilyDb;

const { newFamily, seed, seedPerson, seedFace, seedTags } = peopleKit(() => ({ app, db, auth }));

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
      description: null,
      tags: [],
      canDescribe: true,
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

  it('neighbors follow a filter, also from a photo that does not match it', async () => {
    const f = newFamily();
    const owner = await f.person();
    const other = await f.person();
    const visibility = 'private';
    const p1 = await seed(owner, { takenAtLocal: '2023-01-01 10:00:00', visibility });
    await seed(other, { takenAtLocal: '2022-06-01 10:00:00', visibility });
    const shown = await seed(owner, { takenAtLocal: '2022-01-01 10:00:00' });
    const p2 = await seed(owner, { takenAtLocal: '2021-01-01 10:00:00', visibility });
    const of = async (id: string) =>
      (await owner.get(`/assets/${id}/neighbors?visibility=private`).expect(200)).body;
    expect(await of(p1.id)).toEqual({ previous: null, next: p2.id });
    expect(await of(shown.id)).toEqual({ previous: p1.id, next: p2.id });
    expect(await of(p2.id)).toEqual({ previous: p1.id, next: null });
    // A filter that matches nothing leaves no neighbours; the photo itself is still there.
    const none = await owner.get(`/assets/${shown.id}/neighbors?kind=video`).expect(200);
    expect(none.body).toEqual({ previous: null, next: null });
  });

  it('neighbors follow the people asked for', async () => {
    const f = newFamily();
    const owner = await f.person();
    const anna = await seedPerson(owner, 'Anna');
    const named = async (who: typeof owner, takenAtLocal: string, o = {}) => {
      const { id } = await seed(who, { takenAtLocal, ...o });
      await seedFace(who, id, anna);
      return id;
    };
    const recent = await named(owner, '2023-01-01 10:00:00');
    const { id: between } = await seed(owner, { takenAtLocal: '2022-01-01 10:00:00' });
    await named(await f.person(), '2021-06-01 10:00:00', { visibility: 'private' });
    const old = await named(owner, '2021-01-01 10:00:00');
    const of = async (id: string) =>
      (await owner.get(`/assets/${id}/neighbors?person=${anna}`).expect(200)).body;
    expect(await of(recent)).toEqual({ previous: null, next: old });
    expect(await of(between)).toEqual({ previous: recent, next: old });
  });

  it('neighbors follow the tags asked for', async () => {
    const owner = await newFamily().person();
    const tagged = async (takenAtLocal: string) => {
      const { id } = await seed(owner, { takenAtLocal });
      await seedTags(owner, id, ['Дача']);
      return id;
    };
    const recent = await tagged('2023-01-01 10:00:00');
    const { id: between } = await seed(owner, { takenAtLocal: '2022-01-01 10:00:00' });
    const old = await tagged('2021-01-01 10:00:00');
    const of = async (id: string) =>
      (await owner.get(`/assets/${id}/neighbors?tag=${encodeURIComponent('дача')}`).expect(200))
        .body;
    expect(await of(recent)).toEqual({ previous: null, next: old });
    expect(await of(between)).toEqual({ previous: recent, next: old });
  });

  it("another member's private photo is NOT_FOUND with a filter too", async () => {
    const f = newFamily();
    const owner = await f.person();
    const secret = await seed(await f.person(), { visibility: 'private' });
    const res = await owner.get(`/assets/${secret.id}/neighbors?visibility=private`).expect(404);
    expect(res.body).toEqual(notFound);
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
