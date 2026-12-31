import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
import { restoreMemberFiles } from '../identity/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { addMember, clientIp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { planFiles } from './archive-exports.service.js';
import { BuildPart } from './build-part.js';
import { type ExportBody, exportRow, startExportsApp, storedKit, zipEntries } from './testing.js';

// The real thing, watched: reading every file is what a poll must not do.
vi.mock('./archive-exports.service.js', async (original) => {
  const real = await original<typeof import('./archive-exports.service.js')>();
  return { ...real, planFiles: vi.fn(real.planFiles) };
});

let app: INestApplication;
let db: Database;
let auth: Auth;
let storage: BlobStorage;
const kit = peopleKit(() => ({ app, db, auth }));
const { newFamily, seed } = kit;
const stored = storedKit(() => app, seed);

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
  storage = app.get<BlobStorage>(BLOB_STORAGE);
});
afterAll(() => app.close());

const DAY = 86_400_000;
const FIRST = { retryCount: 0, retryLimit: 2 };
const NOTHING = { code: 'NOT_FOUND', params: {} };

const url = (who: Person, rest = '') => `/departed/${who.ctx.familyId}${rest}`;

const partKeyOf = (who: Person, exportId: string) =>
  app.get(FamilyDb).run(who.ctx, async (trx) =>
    trx
      .selectFrom('exportPart')
      .select('storageKey')
      .where('exportId', '=', exportId)
      .executeTakeFirst()
      .then((row) => row?.storageKey ?? null),
  );

async function remove(owner: Person, member: Person): Promise<void> {
  const { id } = await db
    .selectFrom('member')
    .select('id')
    .where('organizationId', '=', member.ctx.familyId)
    .where('userId', '=', member.ctx.userId)
    .executeTakeFirstOrThrow();
  await owner.del(`/family/members/${id}`).expect(200);
}

/** Someone with one private file, removed from the family by its owner. */
async function departed() {
  const f = newFamily();
  const owner = await f.person('owner');
  const me = await f.person();
  const file = await stored(me, 'no-exif.jpg', { mime: 'image/jpeg', visibility: 'private' });
  await remove(owner, me);
  return { f, owner, me, file };
}

describe('a departed member', () => {
  it('sees and downloads their private files without rejoining', async () => {
    const { me, file } = await departed();
    const { name } = await db
      .selectFrom('organization')
      .select('name')
      .where('id', '=', me.ctx.familyId)
      .executeTakeFirstOrThrow();
    const before = await me.get(url(me)).expect(200);
    expect(before.body).toEqual({
      familyName: name,
      items: 1,
      bytes: file.bytes.length,
      parts: 1,
      eraseAt: expect.any(String),
      export: null,
    });
    const left = new Date(before.body.eraseAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(29.9 * DAY);
    expect(left).toBeLessThanOrEqual(30 * DAY);

    const made = (await me.post(url(me, '/export')).expect(201)).body as ExportBody;
    expect(made).toMatchObject({ kind: 'departed', status: 'queued' });
    expect((await me.get(url(me, '/export/parts/1/file')).expect(409)).body.code).toBe(
      'EXPORT_NOT_READY',
    );
    await app.get(BuildPart).run({ ...me.ctx, exportId: made.id, part: 1 }, FIRST);
    expect((await me.get(url(me)).expect(200)).body.export).toMatchObject({
      id: made.id,
      status: 'ready',
      parts: [{ number: 1, status: 'ready' }],
    });
    const res = await me.get(url(me, '/export/parts/1/file')).expect(302);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const got = await zipEntries(storage, (await partKeyOf(me, made.id))!);
    expect(got).toHaveLength(2);
    expect(got[0]!.bytes.equals(file.bytes)).toBe(true);
  });

  it('gets the pages of a document, not the PDF made of them (A8d)', async () => {
    const f = newFamily();
    const [owner, me] = [await f.person('owner'), await f.person()];
    const hidden = { mime: 'image/jpeg', visibility: 'private' } as const;
    const pages = [
      await stored(me, 'no-exif.jpg', { ...hidden, name: 'front.jpg' }),
      await stored(me, 'ocr-photo.jpg', { ...hidden, name: 'back.jpg' }),
    ];
    await kit.joined(me, pages, { title: 'ID card', visibility: 'private' });
    await remove(owner, me);
    const bytes = pages.reduce((sum, page) => sum + page.bytes.length, 0);
    expect((await me.get(url(me)).expect(200)).body).toMatchObject({ items: 2, bytes });
    const made = (await me.post(url(me, '/export')).expect(201)).body as ExportBody;
    await app.get(BuildPart).run({ ...me.ctx, exportId: made.id, part: 1 }, FIRST);
    const got = await zipEntries(storage, (await partKeyOf(me, made.id))!);
    expect(got.map((e) => e.name)).toEqual([
      'Documents/ID card/01 front.jpg',
      'Documents/ID card/01 front.jpg.json',
      'Documents/ID card/02 back.jpg',
      'Documents/ID card/02 back.jpg.json',
    ]);
  });

  it('says the same while the archive is prepared, without reading every file again', async () => {
    const { me } = await departed();
    const { body: before } = await me.get(url(me)).expect(200);
    await me.post(url(me, '/export')).expect(201);
    vi.mocked(planFiles).mockClear();
    const { body: during } = await me.get(url(me)).expect(200);
    expect(during).toEqual({ ...before, export: expect.objectContaining({ status: 'queued' }) });
    await me.get(url(me, '/export/parts/1/file')).expect(409);
    await me.del(url(me, '/export')).expect(204);
    expect(planFiles).not.toHaveBeenCalled();
    const { body: after } = await me.get(url(me)).expect(200);
    expect(after).toEqual(before);
  });

  it('asks for one at a time, and may cancel it', async () => {
    const { me } = await departed();
    await me.post(url(me, '/export')).expect(201);
    expect((await me.post(url(me, '/export')).expect(429)).body.code).toBe('EXPORT_BUSY');
    await me.del(url(me, '/export')).expect(204);
    expect((await me.get(url(me)).expect(200)).body.export).toBeNull();
    await me.del(url(me, '/export')).expect(404);
    await me.post(url(me, '/export')).expect(201);
  });

  it('does not reach files trashed before leaving, or shared ones', async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const me = await f.person();
    await seed(me, { visibility: 'private', deleted: true });
    await seed(me, { visibility: 'family' });
    await remove(owner, me);
    expect((await me.get(url(me)).expect(404)).body).toEqual(NOTHING);
  });

  it('a stranger, a current member and a missing family get the same 404', async () => {
    const { f, me, owner } = await departed();
    const stranger = await newFamily().person('owner');
    const current = await f.person();
    await seed(current, { visibility: 'private' });
    const missing = `/departed/${randomUUID()}`;
    for (const [who, base] of [
      [stranger, url(me)],
      [current, url(me)],
      [owner, url(me)],
      [me, missing],
      [me, '/departed/not-an-id'],
    ] as const) {
      expect((await who.get(base).expect(404)).body).toEqual(NOTHING);
      expect((await who.post(`${base}/export`).expect(404)).body).toEqual(NOTHING);
      expect((await who.del(`${base}/export`).expect(404)).body).toEqual(NOTHING);
      expect((await who.get(`${base}/export/parts/1/file`).expect(404)).body).toEqual(NOTHING);
    }
  });

  it('needs a session', async () => {
    const { me } = await departed();
    await request(app.getHttpServer()).get(url(me)).set('x-forwarded-for', clientIp()).expect(401);
  });

  it('after the erase date there is nothing, even before the nightly purge', async () => {
    const { me } = await departed();
    await app.get(FamilyDb).run(me.ctx, (trx) =>
      trx
        .updateTable('asset')
        .set({ deletedAt: new Date(Date.now() - 30 * DAY - 1000) })
        .where('ownerId', '=', me.ctx.userId)
        .execute(),
    );
    await me.get(url(me)).expect(404);
    await me.post(url(me, '/export')).expect(404);
  });

  it('leaves no trace in the audit log', async () => {
    const { me, owner } = await departed();
    const events = () =>
      app
        .get(FamilyDb)
        .run(owner.ctx, (trx) => trx.selectFrom('auditEvent').select('id').execute());
    const before = await events();
    const made = (await me.post(url(me, '/export')).expect(201)).body as ExportBody;
    await app.get(BuildPart).run({ ...me.ctx, exportId: made.id, part: 1 }, FIRST);
    expect(await events()).toEqual(before);
  });

  it('rejoining during the build drops the export and leaves no objects', async () => {
    const { me } = await departed();
    const made = (await me.post(url(me, '/export')).expect(201)).body as ExportBody;
    let key: string | null = null;
    const stub: BlobStorage = Object.create(storage, {
      read: {
        value: async (source: string) => {
          key = await partKeyOf(me, made.id);
          await addMember(db, me.ctx.familyId, me.ctx.userId, 'member');
          await app
            .get(FamilyDb)
            .run(me.ctx, (trx) => restoreMemberFiles(trx, me.ctx.familyId, me.ctx.userId));
          return storage.read(source);
        },
      },
    });
    await new BuildPart(app.get(FamilyDb), app.get(JobsService), stub).run(
      { ...me.ctx, exportId: made.id, part: 1 },
      FIRST,
    );
    expect(await exportRow(app, me.ctx, made.id)).toBeUndefined();
    expect(key).toMatch(/^exports\//);
    expect(await storage.head(key!)).toBeNull();
    await me.get(url(me)).expect(404);
  });
});
