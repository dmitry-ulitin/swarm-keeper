import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import {
  clientIp,
  createFamily,
  createMember,
  ownerDatabase,
  sessionFor,
} from '../identity/testing.js';
import { peopleKit } from './people.testing.js';
import {
  type InitAnswer,
  putParts,
  sha256,
  startArchiveApp,
  uploadClient,
  withCopy,
} from './testing.js';
import { type TimelineItem, type TimelinePage, TimelineService } from './timeline.service.js';
import { VerifyUpload } from './verify-upload.js';

type Person = Awaited<ReturnType<typeof setup>>['owner'];
let app: INestApplication;
let db: Database;
let auth: Auth;
let familyDb: FamilyDb;
const { seedPerson, seedFace, seedTags } = peopleKit(() => ({ app, db, auth }));

async function setup() {
  const { familyId } = await createFamily(db);
  const person = async (role = 'member', family = familyId) => {
    const user = await createMember(db, family, role);
    const authorization = await sessionFor(auth, db, user.id, family);
    const ctx: FamilyContext = { familyId: family, userId: user.id };
    const get = (path: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', authorization)
        .set('x-forwarded-for', clientIp());
    return { ctx, authorization, get };
  };
  return { familyId, person, owner: await person() };
}

interface AssetSeed {
  kind?: 'photo' | 'video' | 'document';
  takenAtLocal?: string | null;
  takenAtOffset?: number | null;
  fileModifiedAt?: string | null;
  createdAt?: string;
  status?: 'processing' | 'ready' | 'failed';
  visibility?: 'private' | 'family';
  deleted?: boolean;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  name?: string;
}

/** Inserts a blob and an asset straight into the database, as `who`. */
async function seed(who: Person, o: AssetSeed = {}): Promise<string> {
  return familyDb.run(who.ctx, async (trx) => {
    const blob = await trx
      .insertInto('blob')
      .values({
        familyId: who.ctx.familyId,
        sha256: randomBytes(32).toString('hex'),
        size: 10,
        mime: 'image/jpeg',
        storageKey: `test/${randomUUID()}`,
        width: o.width ?? null,
        height: o.height ?? null,
        durationMs: o.durationMs ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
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
        fileModifiedAt: o.fileModifiedAt ?? null,
        status: o.status ?? 'ready',
        visibility: o.visibility ?? 'family',
        ...(o.createdAt && { createdAt: o.createdAt }),
        ...(o.deleted && { deletedAt: new Date() }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return asset.id;
  });
}

async function page(who: Person, query = ''): Promise<TimelinePage> {
  return (await who.get(`/timeline${query}`).expect(200)).body as TimelinePage;
}

async function all(who: Person, limit: number): Promise<TimelineItem[]> {
  const out: TimelineItem[] = [];
  let cursor: string | null = null;
  do {
    const res: TimelinePage = await page(
      who,
      `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    out.push(...res.items);
    cursor = res.nextCursor;
  } while (cursor);
  return out;
}

const idsOf = async (who: Person, query: string) =>
  (await page(who, query)).items.map((item) => item.id);

/** One combination of every kind of condition, and each alone. */
const FILTERS = [
  '?owner=me',
  '?visibility=private',
  '?visibility=family',
  '?uploadedAfter=2026-06-01T00:00:00.000Z',
  '?kind=video',
  '?kind=photo',
  '?owner=me&visibility=private&uploadedAfter=2026-06-01T00:00:00Z&kind=photo',
];

/** The owner's old family photo, private photo and private clip, and a relative's family photo. */
async function seedMixed(owner: Person, other: Person) {
  const size = { width: 300, height: 200 };
  return {
    old: await seed(owner, {
      ...size,
      takenAtLocal: '2024-03-01T10:00:00',
      createdAt: '2026-01-01T00:00:00Z',
    }),
    mine: await seed(owner, {
      ...size,
      takenAtLocal: '2024-03-02T10:00:00',
      createdAt: '2026-06-01T00:00:00Z',
      visibility: 'private',
    }),
    clip: await seed(owner, {
      kind: 'video',
      takenAtLocal: '2023-12-01T10:00:00',
      createdAt: '2026-06-02T00:00:00Z',
      visibility: 'private',
    }),
    theirs: await seed(other, {
      ...size,
      takenAtLocal: '2024-03-03T10:00:00',
      createdAt: '2026-06-03T00:00:00Z',
    }),
  };
}

describe('timeline routes', () => {
  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
  });
  afterAll(() => app.close());

  it('lists newest first by capture time, then file date, then upload time', async () => {
    const { owner } = await setup();
    const a = await seed(owner, { takenAtLocal: '2024-03-01T10:00:00', width: 640, height: 480 });
    const b = await seed(owner, { fileModifiedAt: '2024-05-01T00:00:00Z' });
    const c = await seed(owner, { createdAt: '2025-01-01T00:00:00Z' });
    const { items, nextCursor } = await page(owner);
    expect(items.map((i) => i.id)).toEqual([c, b, a]);
    expect(nextCursor).toBeNull();
    expect(items[1]!.sortAt).toBe('2024-05-01T00:00:00.000');
    expect(items[1]!.takenAt).toBeNull();
    expect(items[2]).toEqual({
      id: a,
      kind: 'photo',
      status: 'ready',
      width: 640,
      height: 480,
      durationMs: null,
      takenAt: { local: '2024-03-01T10:00:00.000', offset: null },
      sortAt: '2024-03-01T10:00:00.000',
      originalName: 'a.jpg',
      canDelete: true,
      visibility: 'family',
      canChangeVisibility: true,
      favorite: false,
      pictureVersion: 0,
    });
  });

  it('keeps the capture offset when the file states one', async () => {
    const { owner } = await setup();
    await seed(owner, { takenAtLocal: '2024-03-01T10:00:00.5', takenAtOffset: 180 });
    const [item] = (await page(owner)).items;
    expect(item!.takenAt).toEqual({ local: '2024-03-01T10:00:00.500', offset: 180 });
  });

  it('pages never repeat or skip rows with equal sort keys', async () => {
    const { owner } = await setup();
    const ids = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await seed(owner, { takenAtLocal: '2024-03-01T10:00:00' }));
    }
    const pages: TimelinePage[] = [];
    let cursor: string | null = null;
    do {
      const res: TimelinePage = await page(
        owner,
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      pages.push(res);
      cursor = res.nextCursor;
    } while (cursor);
    expect(pages.map((p) => p.items.length)).toEqual([2, 2, 1]);
    const seen = pages.flatMap((p) => p.items.map((i) => i.id));
    expect(new Set(seen).size).toBe(5);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('orders sub-second times correctly across pages', async () => {
    const { owner } = await setup();
    const a = await seed(owner, { takenAtLocal: '2024-03-01T10:00:00.123' });
    const b = await seed(owner, { takenAtLocal: '2024-03-01T10:00:00.124' });
    const c = await seed(owner, { takenAtLocal: '2024-03-01T10:00:00.125' });
    expect((await all(owner, 1)).map((i) => i.id)).toEqual([c, b, a]);
  });

  it("leaves out deleted assets, documents, other families and other members' private assets", async () => {
    const { owner, person } = await setup();
    const other = await person();
    const kept = await seed(owner, {});
    const video = await seed(other, { kind: 'video', durationMs: 1500 });
    await seed(owner, { deleted: true });
    await seed(owner, { kind: 'document' });
    await seed(other, { visibility: 'private' });
    const stranger = (await setup()).owner;
    await seed(stranger, {});
    const ids = (await page(owner)).items.map((i) => i.id);
    expect(ids.sort()).toEqual([kept, video].sort());
  });

  it('shows the caller their own private assets', async () => {
    const { owner } = await setup();
    const mine = await seed(owner, { visibility: 'private' });
    expect((await page(owner)).items.map((i) => i.id)).toEqual([mine]);
  });

  it('rejects a bad limit and a bad cursor', async () => {
    const { owner } = await setup();
    for (const limit of ['0', '501', 'x', '1.5']) {
      const res = await owner.get(`/timeline?limit=${limit}`).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'limit' } });
    }
    const bad = Buffer.from(JSON.stringify(['nope', 'x'])).toString('base64url');
    for (const cursor of ['!!', bad, Buffer.from('[1,2]').toString('base64url')]) {
      const res = await owner.get(`/timeline?cursor=${cursor}`).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'cursor' } });
    }
  });

  it('defaults to 200 items a page', async () => {
    const { owner } = await setup();
    await familyDb.run(owner.ctx, async (trx) => {
      await sql`
        with b as (
          insert into blob (family_id, sha256, size, mime, storage_key)
          select ${owner.ctx.familyId}, md5(g::text || random()::text) || md5(g::text), 1, 'image/jpeg', 'k' || g
          from generate_series(1, 201) g returning id
        )
        insert into asset (family_id, owner_id, blob_id, kind, original_name)
        select ${owner.ctx.familyId}, ${owner.ctx.userId}, id, 'photo', 'x.jpg' from b`.execute(
        trx,
      );
    });
    const first = await page(owner);
    expect(first.items).toHaveLength(200);
    expect(first.nextCursor).not.toBeNull();
  });

  it('summarises photos and videos per month, newest first', async () => {
    const { owner } = await setup();
    await seed(owner, { takenAtLocal: '2024-03-01T10:00:00' });
    await seed(owner, { takenAtLocal: '2024-03-31T23:59:59' });
    await seed(owner, { takenAtLocal: '2024-03-15T12:00:00', kind: 'video' });
    await seed(owner, { takenAtLocal: '2023-12-01T00:00:00' });
    await seed(owner, { takenAtLocal: '2023-11-01T00:00:00', kind: 'document' });
    await seed(owner, { takenAtLocal: '2023-11-01T00:00:00', deleted: true });
    const res = await owner.get('/timeline/summary').expect(200);
    expect(res.body).toEqual({
      months: [
        { month: '2024-03', photos: 2, videos: 1, ratio: 3 },
        { month: '2023-12', photos: 1, videos: 0, ratio: 1 },
      ],
    });
  });

  it('sums the proportions of a month as the web lays them out', async () => {
    const { owner } = await setup();
    const takenAtLocal = '2024-03-01T10:00:00';
    await seed(owner, { takenAtLocal, width: 300, height: 200 });
    await seed(owner, { takenAtLocal, width: 200, height: 400 });
    // Wider than 4:1 counts as 4:1; no size, or a zero one, counts as square.
    await seed(owner, { takenAtLocal, width: 5000, height: 500 });
    await seed(owner, { takenAtLocal });
    await seed(owner, { takenAtLocal, width: 100, height: 0 });
    const res = await owner.get('/timeline/summary').expect(200);
    expect(res.body).toEqual({ months: [{ month: '2024-03', photos: 5, videos: 0, ratio: 8 }] });
  });

  it('gives exactly one month, to its first and last millisecond', async () => {
    const { owner } = await setup();
    await seed(owner, { takenAtLocal: '2024-02-29T23:59:59.999' });
    const first = await seed(owner, { takenAtLocal: '2024-03-01T00:00:00.000' });
    const last = await seed(owner, { takenAtLocal: '2024-03-31T23:59:59.999' });
    await seed(owner, { takenAtLocal: '2024-04-01T00:00:00.000' });
    const got = await page(owner, '?month=2024-03');
    expect(got.items.map((i) => i.id)).toEqual([last, first]);
    expect(got.nextCursor).toBeNull();
    expect(await page(owner, '?month=2019-01')).toEqual({ items: [], nextCursor: null });
  });

  it('pages inside a month with a cursor', async () => {
    const { owner } = await setup();
    const ids = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await seed(owner, { takenAtLocal: '2024-03-10T10:00:00' }));
    }
    await seed(owner, { takenAtLocal: '2024-02-10T10:00:00' });
    const pages: TimelinePage[] = [];
    let cursor: string | null = null;
    do {
      const res: TimelinePage = await page(
        owner,
        `?month=2024-03&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      pages.push(res);
      cursor = res.nextCursor;
    } while (cursor);
    expect(pages.map((p) => p.items.length)).toEqual([2, 2, 1]);
    expect(pages.flatMap((p) => p.items.map((i) => i.id)).sort()).toEqual([...ids].sort());
  });

  it('lists months far from today', async () => {
    const { owner } = await setup();
    const old = await seed(owner, { takenAtLocal: '1904-01-01T00:00:00' });
    const future = await seed(owner, { takenAtLocal: '2099-12-31T23:00:00' });
    const { months } = (await owner.get('/timeline/summary').expect(200)).body as {
      months: { month: string }[];
    };
    expect(months.map((m) => m.month)).toEqual(['2099-12', '1904-01']);
    expect((await page(owner, '?month=1904-01')).items.map((i) => i.id)).toEqual([old]);
    expect((await page(owner, '?month=2099-12')).items.map((i) => i.id)).toEqual([future]);
  });

  it.each(['2024-13', '2024-3', '0000-01', 'march', ''])('rejects month=%s', async (month) => {
    const { owner } = await setup();
    const res = await owner.get(`/timeline?month=${month}`).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'month' } });
  });

  it("keeps others' private photos and other families out of a month and its sums", async () => {
    const { owner, person } = await setup();
    const other = await person();
    const takenAtLocal = '2024-03-01T10:00:00';
    const mine = await seed(owner, { takenAtLocal, width: 300, height: 200 });
    await seed(other, { takenAtLocal, width: 300, height: 200, visibility: 'private' });
    await seed((await setup()).owner, { takenAtLocal, width: 300, height: 200 });
    const res = await owner.get('/timeline/summary').expect(200);
    expect(res.body).toEqual({ months: [{ month: '2024-03', photos: 1, videos: 0, ratio: 1.5 }] });
    expect((await page(owner, '?month=2024-03')).items.map((i) => i.id)).toEqual([mine]);
  });

  describe('with a filter', () => {
    it('filters by owner, visibility, upload time and kind, alone and together', async () => {
      const { owner, person } = await setup();
      const { old, mine, clip, theirs } = await seedMixed(owner, await person());
      const of = async (query: string) => await idsOf(owner, query);
      expect(await of('?owner=me')).toEqual([mine, old, clip]);
      expect(await of('?visibility=private')).toEqual([mine, clip]);
      expect(await of('?visibility=family')).toEqual([theirs, old]);
      // The moment itself counts.
      expect(await of('?uploadedAfter=2026-06-01T00:00:00.000Z')).toEqual([theirs, mine, clip]);
      expect(await of('?uploadedAfter=2026-06-01T00:00:00.001Z')).toEqual([theirs, clip]);
      expect(await of('?kind=video')).toEqual([clip]);
      expect(await of('?kind=photo')).toEqual([theirs, mine, old]);
      expect(
        await of('?owner=me&visibility=private&uploadedAfter=2026-06-01T00:00:00Z&kind=photo'),
      ).toEqual([mine]);
    });

    it.each(FILTERS)('the summary agrees with the pages: %s', async (query) => {
      const { owner, person } = await setup();
      await seedMixed(owner, await person());
      const counted = new Map<string, { photos: number; videos: number; ratio: number }>();
      for (const item of (await page(owner, query)).items) {
        const month = item.sortAt.slice(0, 7);
        const sum = counted.get(month) ?? { photos: 0, videos: 0, ratio: 0 };
        if (item.kind === 'video') sum.videos++;
        else sum.photos++;
        sum.ratio += item.width && item.height ? item.width / item.height : 1;
        counted.set(month, sum);
      }
      const res = await owner.get(`/timeline/summary${query}`).expect(200);
      expect(res.body.months).toEqual([...counted].map(([month, sum]) => ({ month, ...sum })));
      expect(res.body.months.length).toBeGreaterThan(0);
    });

    it('pages with a cursor and combines with a month', async () => {
      const { owner, person } = await setup();
      const { old, mine, clip } = await seedMixed(owner, await person());
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const res: TimelinePage = await page(
          owner,
          `?owner=me&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        walked.push(...res.items.map((item) => item.id));
        cursor = res.nextCursor;
      } while (cursor);
      expect(walked).toEqual([mine, old, clip]);
      expect(await idsOf(owner, '?owner=me&month=2024-03')).toEqual([mine, old]);
    });

    it.each(FILTERS)(
      "reaches neither others' private photos nor another family's: %s",
      async (query) => {
        const { owner, person } = await setup();
        const other = await person();
        const hidden = { createdAt: '2026-06-05T00:00:00Z', visibility: 'private' } as const;
        await seed(other, hidden);
        await seed(other, { ...hidden, kind: 'video' });
        const stranger = (await setup()).owner;
        await seedMixed(stranger, stranger);
        expect(await idsOf(owner, query)).toEqual([]);
        const res = await owner.get(`/timeline/summary${query}`).expect(200);
        expect(res.body).toEqual({ months: [] });
      },
    );

    it.each([
      ['owner', 'someone'],
      ['visibility', 'secret'],
      ['kind', 'document'],
      ['kind', ''],
      ['favorite', 'false'],
      ['favorite', '1'],
      ['favorite', ''],
      ['favorite', 'true&favorite=true'],
      ['uploadedAfter', 'yesterday'],
      ['uploadedAfter', '2026-02-30T00:00:00Z'],
      ['uploadedAfter', '0000-01-01T00:00:00Z'],
      ['uploadedAfter', '2026-06-01T25:00:00Z'],
      ['uploadedAfter', '2026-06-01T00:00:00'],
    ])('refuses %s=%s on every route', async (field, value) => {
      const { owner } = await setup();
      const id = await seed(owner);
      for (const path of ['/timeline', '/timeline/summary', `/assets/${id}/neighbors`]) {
        const res = await owner.get(`${path}?${field}=${value}`).expect(400);
        expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field } });
      }
    });

    it('refuses a parameter given twice', async () => {
      const { owner } = await setup();
      const res = await owner.get('/timeline?kind=photo&kind=video').expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'kind' } });
    });
  });

  describe('with people', () => {
    const at = (day: number) => ({ takenAtLocal: `2024-03-0${day}T10:00:00` });

    /** Anna alone on one photo (twice), with Boris on another, Boris alone on a third. */
    async function seedPeople(owner: Person) {
      const anna = await seedPerson(owner, 'Anna');
      const boris = await seedPerson(owner, 'Boris');
      const alone = await seed(owner, at(3));
      const both = await seed(owner, at(2));
      const his = await seed(owner, at(1));
      await seedFace(owner, alone, anna, { x: 0.1 });
      await seedFace(owner, alone, anna, { x: 0.6 });
      await seedFace(owner, both, anna);
      await seedFace(owner, both, boris);
      await seedFace(owner, his, boris);
      return { anna, boris, alone, both, his };
    }

    it('one person, each photo once; two persons, only photos with both', async () => {
      const { owner } = await setup();
      const { anna, boris, alone, both, his } = await seedPeople(owner);
      await seed(owner, at(4));
      expect(await idsOf(owner, `?person=${anna}`)).toEqual([alone, both]);
      expect(await idsOf(owner, `?person=${boris}`)).toEqual([both, his]);
      expect(await idsOf(owner, `?person=${anna}&person=${boris}`)).toEqual([both]);
      expect(await idsOf(owner, `?person=${anna}&person=${anna.toUpperCase()}`)).toEqual([
        alone,
        both,
      ]);
      const res = await owner.get(`/timeline/summary?person=${anna}`).expect(200);
      expect(res.body).toEqual({ months: [{ month: '2024-03', photos: 2, videos: 0, ratio: 2 }] });
    });

    it('takes only confirmed names, on photos', async () => {
      const { owner } = await setup();
      const anna = await seedPerson(owner, 'Anna');
      const suggested = await seed(owner);
      await seedFace(owner, suggested, anna, { state: 'suggested' });
      const removed = await seed(owner);
      await seedFace(owner, removed, anna, { state: 'deleted' });
      // Once a photo, now a document: its marks stay, unseen.
      const document = await seed(owner, { kind: 'document' });
      await seedFace(owner, document, anna);
      const video = await seed(owner, { kind: 'video' });
      await seedFace(owner, video, anna);
      expect(await idsOf(owner, `?person=${anna}`)).toEqual([]);
    });

    it('narrows with the other conditions, and pages with a cursor', async () => {
      const { owner } = await setup();
      const { anna, alone, both } = await seedPeople(owner);
      await owner.get(`/timeline?person=${anna}&favorite=true&kind=photo`).expect(200, {
        items: [],
        nextCursor: null,
      });
      await familyDb.run(owner.ctx, (trx) =>
        trx
          .insertInto('favorite')
          .values({
            familyId: owner.ctx.familyId,
            userId: owner.ctx.userId,
            assetId: both,
            marked: true,
          })
          .execute(),
      );
      expect(await idsOf(owner, `?person=${anna}&favorite=true&kind=photo`)).toEqual([both]);
      expect(await idsOf(owner, `?person=${anna}&kind=video`)).toEqual([]);
      const first = await page(owner, `?person=${anna}&limit=1`);
      expect(first.items.map((i) => i.id)).toEqual([alone]);
      expect(await idsOf(owner, `?person=${anna}&cursor=${first.nextCursor}`)).toEqual([both]);
    });

    it("finds nothing for an unknown id, and never another member's private photo", async () => {
      const { owner, person } = await setup();
      const other = await person();
      const anna = await seedPerson(other, 'Anna');
      const hidden = await seed(other, { visibility: 'private' });
      await seedFace(other, hidden, anna);
      const stranger = (await setup()).owner;
      const theirs = await seed(stranger);
      const namesake = await seedPerson(stranger, 'Anna');
      await seedFace(stranger, theirs, namesake);
      for (const id of [anna, namesake, randomUUID()]) {
        expect(await idsOf(owner, `?person=${id}`)).toEqual([]);
      }
      expect(await idsOf(other, `?person=${anna}`)).toEqual([hidden]);
    });

    it('takes up to ten ids, counted as sent', async () => {
      const { owner } = await setup();
      const id = await seedPerson(owner, 'Anna');
      const times = (n: number) => Array.from({ length: n }, () => `person=${id}`).join('&');
      await owner.get(`/timeline?${times(10)}`).expect(200);
      await owner.get(`/timeline?${times(11)}`).expect(400);
    });

    const id = randomUUID();
    it.each([
      'person=x',
      'person=',
      `person=${id}&person=x`,
      `person[]=${id}`,
      `person[x]=${id}`,
      `person[0][a]=${id}`,
      Array.from({ length: 11 }, () => `person=${randomUUID()}`).join('&'),
    ])('refuses %s on every route', async (query) => {
      const { owner } = await setup();
      const asset = await seed(owner);
      for (const path of [
        '/timeline',
        '/timeline/summary',
        '/timeline/covers',
        `/assets/${asset}/neighbors`,
      ]) {
        const res = await owner.get(`${path}?${query}`).expect(400);
        expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'person' } });
      }
    });
  });

  describe('with tags', () => {
    const at = (day: number) => ({ takenAtLocal: `2024-03-0${day}T10:00:00` });
    const q = (...names: string[]) =>
      `?${names.map((name) => `tag=${encodeURIComponent(name)}`).join('&')}`;

    async function seedTagged(owner: Person) {
      const dacha = await seed(owner, at(3));
      await seedTags(owner, dacha, ['Дача']);
      const both = await seed(owner, { ...at(2), kind: 'video' });
      await seedTags(owner, both, ['дача', 'Лето, 50% & #1+']);
      const summer = await seed(owner, at(1));
      await seedTags(owner, summer, ['Лето, 50% & #1+']);
      await seed(owner, at(4));
      return { dacha, both, summer };
    }

    it('in any case, gives the photos and videos with it; two give those with both', async () => {
      const { owner } = await setup();
      const { dacha, both, summer } = await seedTagged(owner);
      expect(await idsOf(owner, q('ДАЧА'))).toEqual([dacha, both]);
      expect(await idsOf(owner, q(' дача ', 'Дача'))).toEqual([dacha, both]);
      expect(await idsOf(owner, q('Лето, 50% & #1+'))).toEqual([both, summer]);
      expect(await idsOf(owner, q('дача', 'лето, 50% & #1+'))).toEqual([both]);
      const res = await owner.get(`/timeline/summary${q('дача')}`).expect(200);
      expect(res.body).toMatchObject({ months: [{ month: '2024-03', photos: 1, videos: 1 }] });
    });

    it('combines with person, kind, favorite and owner, and pages with a cursor', async () => {
      const { owner, person } = await setup();
      const { dacha, both } = await seedTagged(owner);
      const theirs = await seed(await person(), at(5));
      await seedTags(owner, theirs, ['Дача']);
      const anna = await seedPerson(owner, 'Anna');
      await seedFace(owner, dacha, anna);
      await familyDb.run(owner.ctx, (trx) =>
        trx
          .insertInto('favorite')
          .values({ ...owner.ctx, assetId: both, marked: true })
          .execute(),
      );
      const tag = q('дача');
      expect(await idsOf(owner, tag)).toEqual([theirs, dacha, both]);
      expect(await idsOf(owner, `${tag}&owner=me`)).toEqual([dacha, both]);
      expect(await idsOf(owner, `${tag}&kind=video`)).toEqual([both]);
      expect(await idsOf(owner, `${tag}&favorite=true`)).toEqual([both]);
      expect(await idsOf(owner, `${tag}&person=${anna}`)).toEqual([dacha]);
      const first = await page(owner, `${tag}&limit=1`);
      expect(await idsOf(owner, `${tag}&cursor=${first.nextCursor}`)).toEqual([dacha, both]);
    });

    it('nobody has, or only what the caller does not see has, finds nothing', async () => {
      const { owner, person } = await setup();
      const other = await person();
      const hidden = await seed(other, { visibility: 'private' });
      await seedTags(other, hidden, ['Онколог']);
      const stranger = (await setup()).owner;
      await seedTags(stranger, await seed(stranger), ['Море']);
      await seed(owner);
      await seedTags(owner, await seed(owner, { kind: 'document' }), ['Паспорт']);
      await seedTags(owner, await seed(owner, { deleted: true }), ['Корзина']);
      for (const name of ['Онколог', 'Море', 'Паспорт', 'Корзина', 'нет такого']) {
        expect(await idsOf(owner, q(name))).toEqual([]);
        await owner.get(`/timeline/summary${q(name)}`).expect(200, { months: [] });
      }
      expect(await idsOf(other, q('онколог'))).toEqual([hidden]);
    });

    it.each([
      'tag=',
      'tag=%20',
      'tag=%00',
      'tag=a%00b',
      `tag=${'x'.repeat(101)}`,
      'tag=x&tag=',
      'tag[]=x',
      'tag[x]=x',
      Array.from({ length: 11 }, (_, i) => `tag=t${i}`).join('&'),
    ])('refuses %s on every route', async (query) => {
      const { owner } = await setup();
      const asset = await seed(owner);
      for (const path of [
        '/timeline',
        '/timeline/summary',
        '/timeline/covers',
        `/assets/${asset}/neighbors`,
      ]) {
        const res = await owner.get(`${path}?${query}`).expect(400);
        expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'tag' } });
      }
    });

    it('takes ten', async () => {
      const { owner } = await setup();
      await owner
        .get(`/timeline${q(...Array.from({ length: 10 }, (_, i) => `t${i}`))}`)
        .expect(200);
    });
  });

  it('returns one visible asset and 404 NOT_FOUND for an invisible, deleted or malformed id', async () => {
    const { owner, person } = await setup();
    const other = await person();
    const id = await seed(owner, { takenAtLocal: '2024-03-01T10:00:00', name: 'x.jpg' });
    const res = await other.get(`/assets/${id}`).expect(200);
    expect(res.body).toMatchObject({ id, originalName: 'x.jpg', status: 'ready' });
    const hidden = await seed(owner, { visibility: 'private' });
    const deleted = await seed(owner, { deleted: true });
    const stranger = (await setup()).owner;
    for (const [who, path] of [
      [other, `/assets/${hidden}`],
      [owner, `/assets/${deleted}`],
      [owner, '/assets/not-a-uuid'],
      [stranger, `/assets/${id}`],
    ] as const) {
      const miss = await who.get(path).expect(404);
      expect(miss.body).toEqual({ code: 'NOT_FOUND', params: {} });
    }
  });

  it('lists a freshly verified upload as processing with no dimensions yet', async () => {
    const { owner } = await setup();
    const bytes = randomBytes(1000);
    const client = uploadClient(app, owner.authorization);
    const answer = (
      await client
        .init({
          size: bytes.length,
          mime: 'image/jpeg',
          sha256: sha256(bytes),
          originalName: 'new.jpg',
          fileModifiedAt: '2021-06-01T12:00:00Z',
        })
        .expect(201)
    ).body as InitAnswer;
    await client.complete(answer.uploadId!, await putParts(bytes, answer)).expect(202);
    await app.get(VerifyUpload).run({ ...owner.ctx, uploadId: answer.uploadId! });
    const [item] = (await page(owner)).items;
    expect(item).toMatchObject({
      originalName: 'new.jpg',
      status: 'processing',
      width: null,
      height: null,
      takenAt: null,
      sortAt: '2021-06-01T12:00:00.000',
    });
  });

  it('pages through the index without sorting the family', async () => {
    const { owner } = await setup();
    // Many more than the other specs leave behind, or the plan would depend on which of them ran.
    await familyDb.run(owner.ctx, async (trx) => {
      await sql`
        with b as (
          insert into blob (family_id, sha256, size, mime, storage_key)
          select ${owner.ctx.familyId}, md5(g::text || random()::text) || md5(g::text), 1, 'image/jpeg', 'k' || g
          from generate_series(1, 10000) g returning id
        )
        insert into asset (family_id, owner_id, blob_id, kind, original_name, taken_at_local)
        select ${owner.ctx.familyId}, ${owner.ctx.userId}, id, 'photo', 'x.jpg',
               timestamp '2020-01-01' + (random() * interval '1000 days')
        from b`.execute(trx);
    });
    // Statistics for both sides of the join, as the schema owner: the application role may not
    // analyze, and Postgres only warns and skips the table, leaving the plan to autovacuum's timing.
    const schemaOwner = ownerDatabase();
    try {
      await sql`analyze blob, asset`.execute(schemaOwner);
    } finally {
      await schemaOwner.destroy();
    }
    const timeline = app.get(TimelineService);
    const explain = async (limit: number, month: string | null) =>
      JSON.stringify(
        await familyDb.run(owner.ctx, async (trx) => {
          const res = await sql<{
            'QUERY PLAN': unknown;
          }>`explain (format json) ${timeline.pageQuery(trx, owner.ctx, null, limit, month)}`.execute(
            trx,
          );
          return res.rows[0]!['QUERY PLAN'];
        }),
      );
    const whole = await explain(200, null);
    expect(whole).not.toMatch(/"Node Type":"Sort"/);
    expect(whole).toContain('asset_family_timeline_idx');
    // A month is a range of the same index; its few rows may then be sorted.
    const month = await explain(500, '2021-05');
    expect(month).toContain('asset_family_timeline_idx');
    expect(month).toMatch(/"Index Cond":"[^"]*sort_at >= [^"]*sort_at < /);
  });

  it('an item tells the version of its picture (A8c)', async () => {
    const { owner } = await setup();
    const [plain, turned] = [await seed(owner), await seed(owner)];
    await withCopy(app, owner.ctx, turned);
    const { items } = (await owner.get('/timeline').expect(200)).body as TimelinePage;
    const versions = Object.fromEntries(items.map((i) => [i.id, i.pictureVersion]));
    expect(versions).toEqual({ [plain]: 0, [turned]: 1 });
    expect((await owner.get(`/assets/${turned}`).expect(200)).body.pictureVersion).toBe(1);
  });
});
