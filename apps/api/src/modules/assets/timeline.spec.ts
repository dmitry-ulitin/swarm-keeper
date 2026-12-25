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
import { type InitAnswer, putParts, sha256, startArchiveApp, uploadClient } from './testing.js';
import { type TimelineItem, type TimelinePage, TimelineService } from './timeline.service.js';
import { VerifyUpload } from './verify-upload.js';

type Person = Awaited<ReturnType<typeof setup>>['owner'];
let app: INestApplication;
let db: Database;
let auth: Auth;
let familyDb: FamilyDb;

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
    await familyDb.run(owner.ctx, async (trx) => {
      await sql`
        with b as (
          insert into blob (family_id, sha256, size, mime, storage_key)
          select ${owner.ctx.familyId}, md5(g::text || random()::text) || md5(g::text), 1, 'image/jpeg', 'k' || g
          from generate_series(1, 2000) g returning id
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
});
