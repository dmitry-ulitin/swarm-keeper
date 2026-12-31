import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { upsertDerivative } from './derivative-rows.js';
import { type Person, type Seed, peopleKit } from './people.testing.js';
import { startArchiveApp, withCopy } from './testing.js';
import type { TimelineCovers } from './timeline-covers.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, seedPerson, seedFace, seedTags } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const CAMERA = { make: 'Apple', model: null, lens: null };

/** A photo or video taken at `at` (local time) with a preview, unless `kinds` says which. */
async function shot(
  who: Person,
  at: string,
  o: Seed = {},
  kinds: ('thumb_256' | 'thumb_512')[] = ['thumb_512'],
): Promise<string> {
  const { id, blobId } = await seed(who, { takenAtLocal: at, ...o });
  await app.get(FamilyDb).run(who.ctx, async (trx) => {
    for (const kind of kinds) {
      await upsertDerivative(trx, who.ctx.familyId, blobId, {
        kind,
        storageKey: `test/${blobId}-${kind}`,
        mime: 'image/webp',
        size: 1,
        width: 1,
        height: 1,
      });
    }
  });
  return id;
}

const star = (who: Person, id: string, favorite = true) =>
  who.post('/assets/favorite', { ids: [id], favorite }).expect(200);
const trash = (who: Person, id: string) => who.post('/assets/delete', { ids: [id] }).expect(200);

const covers = async (who: Person, query = '') =>
  (await who.get(`/timeline/covers${query}`).expect(200)).body as TimelineCovers;
const monthCover = async (who: Person, month: string, query = '') =>
  (await covers(who, query)).months.find((one) => one.month === month)?.assetId;

describe('GET /timeline/covers', () => {
  it('gives every month and year its cover, newest first', async () => {
    const member = await newFamily().person();
    const old = await shot(member, '1978-05-02T10:00:00');
    const june = await shot(member, '2021-06-02T10:00:00');
    const august = await shot(member, '2021-08-02T10:00:00', { camera: CAMERA });
    expect(await covers(member)).toEqual({
      years: [
        { year: '2021', assetId: august, pictureVersion: 0 },
        { year: '1978', assetId: old, pictureVersion: 0 },
      ],
      months: [
        { month: '2021-08', assetId: august, pictureVersion: 0 },
        { month: '2021-06', assetId: june, pictureVersion: 0 },
        { month: '1978-05', assetId: old, pictureVersion: 0 },
      ],
    });
  });

  it('prefers the caller’s favorite, then a camera photo, then any photo, then a video', async () => {
    const member = await newFamily().person();
    const video = await shot(member, '2024-03-01T10:00:00', { kind: 'video', camera: CAMERA });
    expect(await monthCover(member, '2024-03')).toBe(video);
    const plain = await shot(member, '2024-03-02T10:00:00');
    expect(await monthCover(member, '2024-03')).toBe(plain);
    const camera = await shot(member, '2024-03-01T11:00:00', { camera: CAMERA });
    expect(await monthCover(member, '2024-03')).toBe(camera);
    await star(member, video);
    expect(await monthCover(member, '2024-03')).toBe(video);
    await star(member, video, false);
    expect(await monthCover(member, '2024-03')).toBe(camera);
  });

  it('knows a camera by its model alone', async () => {
    const member = await newFamily().person();
    const camera = { make: null, model: 'Zenit', lens: null };
    const taken = await shot(member, '2024-03-01T10:00:00', { camera });
    await shot(member, '2024-03-02T10:00:00');
    expect(await monthCover(member, '2024-03')).toBe(taken);
  });

  it('takes the day with the most photos and videos, the later of equal days', async () => {
    const member = await newFamily().person();
    for (const day of ['03', '03', '10', '10', '10']) {
      await shot(member, `2024-03-${day}T10:00:00`, { camera: CAMERA });
    }
    const last = [];
    for (const hour of ['09', '10', '11']) {
      last.push(await shot(member, `2024-03-20T${hour}:00:00`, { camera: CAMERA }));
    }
    expect(await monthCover(member, '2024-03')).toBe(last[1]);
  });

  it('counts the whole day, not only the group the cover comes from', async () => {
    const member = await newFamily().person();
    const alone = await shot(member, '2024-03-05T10:00:00', { camera: CAMERA });
    for (const kind of ['photo', 'photo', 'video'] as const) {
      await shot(member, '2024-03-05T12:00:00', { kind });
    }
    await shot(member, '2024-03-09T10:00:00', { camera: CAMERA });
    await shot(member, '2024-03-09T11:00:00', { camera: CAMERA });
    expect(await monthCover(member, '2024-03')).toBe(alone);
  });

  it('takes the middle one in time, the earlier of two middles', async () => {
    const member = await newFamily().person();
    const ids: string[] = [];
    // Added out of order: time decides.
    for (const hour of ['12', '09', '11']) {
      ids.push(await shot(member, `2024-03-05T${hour}:00:00`));
    }
    expect(await monthCover(member, '2024-03')).toBe(ids[2]);
    await shot(member, '2024-03-05T13:00:00');
    expect(await monthCover(member, '2024-03')).toBe(ids[2]);
  });

  it('chooses a year’s cover over the whole year', async () => {
    const member = await newFamily().person();
    const march = await shot(member, '2024-03-05T10:00:00');
    const august = await shot(member, '2024-08-05T10:00:00');
    await shot(member, '2024-08-05T11:00:00');
    expect((await covers(member)).years).toEqual([
      { year: '2024', assetId: august, pictureVersion: 0 },
    ]);
    await star(member, march);
    expect((await covers(member)).years).toEqual([
      { year: '2024', assetId: march, pictureVersion: 0 },
    ]);
  });

  it('another member’s private photo and star change nothing', async () => {
    const family = newFamily();
    const [member, other] = [await family.person(), await family.person('owner')];
    const plain = await shot(member, '2024-03-01T10:00:00');
    const shared = await shot(member, '2024-03-02T10:00:00');
    const hidden = await shot(other, '2024-03-01T09:00:00', {
      visibility: 'private',
      camera: CAMERA,
    });
    await shot(other, '2023-01-01T09:00:00', { visibility: 'private' });
    await star(other, plain);
    expect(await covers(member)).toEqual({
      years: [{ year: '2024', assetId: shared, pictureVersion: 0 }],
      months: [{ month: '2024-03', assetId: shared, pictureVersion: 0 }],
    });
    // Theirs, to them.
    expect(await monthCover(other, '2024-03')).toBe(plain);
    await star(other, plain, false);
    expect(await monthCover(other, '2024-03')).toBe(hidden);
  });

  it('another family’s photos change nothing', async () => {
    const [member, stranger] = [await newFamily().person(), await newFamily().person()];
    await shot(stranger, '2024-03-01T10:00:00', { camera: CAMERA });
    expect(await covers(member)).toEqual({ years: [], months: [] });
  });

  it('leaves out documents, the trash and files without a preview', async () => {
    const member = await newFamily().person();
    await shot(member, '2024-01-01T10:00:00', { kind: 'document', camera: CAMERA });
    await trash(member, await shot(member, '2024-02-01T10:00:00', { camera: CAMERA }));
    await shot(member, '2024-03-01T10:00:00', { camera: CAMERA }, []);
    await shot(member, '2024-04-01T10:00:00', { camera: CAMERA }, ['thumb_256']);
    expect(await covers(member)).toEqual({ years: [], months: [] });
    const seen = await shot(member, '2024-03-01T11:00:00');
    expect(await covers(member)).toEqual({
      years: [{ year: '2024', assetId: seen, pictureVersion: 0 }],
      months: [{ month: '2024-03', assetId: seen, pictureVersion: 0 }],
    });
  });

  it('follows every condition of the filter', async () => {
    const family = newFamily();
    const [member, other] = [await family.person(), await family.person()];
    const old = { createdAt: '2026-01-01T00:00:00Z' };
    const theirs = await shot(other, '2024-03-01T10:00:00', { ...old, camera: CAMERA });
    const mine = await shot(member, '2024-03-02T10:00:00', old);
    const secret = await shot(member, '2024-03-01T11:00:00', { ...old, visibility: 'private' });
    const clip = await shot(member, '2024-03-01T12:00:00', { ...old, kind: 'video' });
    const fresh = await shot(member, '2024-03-01T13:00:00', {
      createdAt: '2026-06-01T00:00:00Z',
      kind: 'video',
    });
    const of = (query: string) => monthCover(member, '2024-03', query);
    expect(await of('')).toBe(theirs);
    expect(await of('?owner=me')).toBe(secret);
    expect(await of('?owner=me&visibility=family')).toBe(mine);
    expect(await of('?visibility=private')).toBe(secret);
    expect(await of('?uploadedAfter=2026-05-01T00:00:00Z')).toBe(fresh);
    expect(await of('?kind=video')).toBe(clip);
    expect(await of('?favorite=true')).toBeUndefined();
    await star(member, mine);
    expect(await of('?favorite=true')).toBe(mine);
    expect(await of('?favorite=true&kind=video')).toBeUndefined();
  });

  it('follows the tags asked for', async () => {
    const family = newFamily();
    const [member, other] = [await family.person(), await family.person()];
    await shot(member, '2024-03-01T10:00:00', { camera: CAMERA });
    const tagged = await shot(member, '2024-03-02T10:00:00');
    await seedTags(member, tagged, ['Дача']);
    const hidden = await shot(other, '2024-01-02T10:00:00', { visibility: 'private' });
    await seedTags(other, hidden, ['Дача']);
    expect(await covers(member, `?tag=${encodeURIComponent('дача')}`)).toEqual({
      years: [{ year: '2024', assetId: tagged, pictureVersion: 0 }],
      months: [{ month: '2024-03', assetId: tagged, pictureVersion: 0 }],
    });
  });

  it('follows the people asked for', async () => {
    const family = newFamily();
    const [member, other] = [await family.person(), await family.person()];
    const [anna, boris] = [await seedPerson(member, 'Anna'), await seedPerson(member, 'Boris')];
    await shot(member, '2024-03-01T10:00:00', { camera: CAMERA });
    const hers = await shot(member, '2024-03-02T10:00:00');
    await seedFace(member, hers, anna);
    const both = await shot(member, '2024-02-02T10:00:00');
    await seedFace(member, both, anna);
    await seedFace(member, both, boris);
    const hidden = await shot(other, '2024-01-02T10:00:00', { visibility: 'private' });
    await seedFace(other, hidden, anna);
    expect(await covers(member, `?person=${anna}`)).toEqual({
      years: [{ year: '2024', assetId: hers, pictureVersion: 0 }],
      months: [
        { month: '2024-03', assetId: hers, pictureVersion: 0 },
        { month: '2024-02', assetId: both, pictureVersion: 0 },
      ],
    });
    expect(await covers(member, `?person=${anna}&person=${boris}`)).toEqual({
      years: [{ year: '2024', assetId: both, pictureVersion: 0 }],
      months: [{ month: '2024-02', assetId: both, pictureVersion: 0 }],
    });
  });

  it.each([
    ['kind', 'document'],
    ['favorite', 'false'],
    ['uploadedAfter', 'yesterday'],
  ])('refuses %s=%s', async (field, value) => {
    const member = await newFamily().person();
    const res = await member.get(`/timeline/covers?${field}=${value}`).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field } });
  });

  it('a viewer may read them; nobody without a session', async () => {
    const family = newFamily();
    const photo = await shot(await family.person(), '2024-03-01T10:00:00');
    expect(await monthCover(await family.person('viewer'), '2024-03')).toBe(photo);
    await request(app.getHttpServer()).get('/timeline/covers').expect(401);
  });
});

it('covers tell the version of their picture (A8c)', async () => {
  const member = await newFamily().person();
  const id = await shot(member, '2021-06-02T10:00:00');
  await withCopy(app, member.ctx, id);
  const cover = { assetId: id, pictureVersion: 1 };
  expect(await covers(member)).toEqual({
    years: [{ year: '2021', ...cover }],
    months: [{ month: '2021-06', ...cover }],
  });
});
