import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { givePassword } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import { type ExportBody, startExportsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
});
afterAll(() => app.close());

const GiB = 2 ** 30;

const events = (who: Person) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'targetType', 'targetId', 'params'])
        .where('action', '=', 'archive.export')
        .execute(),
    );

/** The files each part packs, as stored. */
const partFiles = (who: Person, exportId: string) =>
  app.get(FamilyDb).run(who.ctx, async (trx) => {
    const rows = await trx
      .selectFrom('exportPart')
      .select('assetIds')
      .where('exportId', '=', exportId)
      .orderBy('number')
      .execute();
    return rows.map((r) => r.assetIds);
  });

describe('POST /exports/mine', () => {
  it("packs the caller's live files, private and documents included", async () => {
    const f = newFamily();
    const me = await f.person();
    const other = await f.person();
    const photo = await seed(me, { visibility: 'private', size: 100 });
    const paper = await seed(me, { kind: 'document', name: 'p.pdf', size: 20 });
    await seed(me, { deleted: true, size: 3 });
    await seed(other, { size: 7 });
    const estimate = await me.post('/exports/mine/estimate').expect(200);
    expect(estimate.body).toEqual({ items: 2, bytes: 120, parts: 1 });

    const body = (await me.post('/exports/mine').expect(201)).body as ExportBody;
    expect(body).toMatchObject({
      kind: 'mine',
      format: 'original',
      status: 'queued',
      total: 2,
      parts: [{ number: 1, size: null, status: 'queued' }],
    });
    expect(body.name).toMatch(/^my-archive-\d{4}-\d{2}-\d{2}$/);
    expect((await partFiles(me, body.id)).flat().sort()).toEqual([photo.id, paper.id].sort());
    const jobs = await sql<{ name: string; data: unknown }>`
      select name, data from pgboss.job where data->>'exportId' = ${body.id}`.execute(db);
    expect(jobs.rows).toEqual([
      { name: 'export.build-large', data: { ...me.ctx, exportId: body.id, part: 1 } },
    ]);
  });

  it('is split into parts, with no limit on the whole', async () => {
    const me = await newFamily().person();
    for (let i = 0; i < 7; i++) await seed(me, { size: 9 * GiB });
    const estimate = await me.post('/exports/mine/estimate').expect(200);
    expect(estimate.body).toEqual({ items: 7, bytes: 63 * GiB, parts: 7 });
    const body = (await me.post('/exports/mine').expect(201)).body as ExportBody;
    expect(body.parts.map((p) => p.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('a viewer may take what is theirs', async () => {
    const viewer = await newFamily().person('viewer');
    await seed(viewer);
    await viewer.post('/exports/mine').expect(201);
  });

  it('nothing of mine is EXPORT_EMPTY', async () => {
    const f = newFamily();
    const me = await f.person();
    await seed(await f.person());
    for (const path of ['/exports/mine', '/exports/mine/estimate']) {
      expect((await me.post(path).expect(422)).body.code).toBe('EXPORT_EMPTY');
    }
  });

  it('two requests at once leave one export', async () => {
    const me = await newFamily().person();
    await seed(me);
    const answers = await Promise.all([me.post('/exports/mine'), me.post('/exports/mine')]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 429]);
    expect(answers.find((a) => a.status === 429)!.body).toEqual({
      code: 'EXPORT_BUSY',
      params: { maxActive: 1 },
    });
    expect((await me.get('/exports').expect(200)).body.items).toHaveLength(1);
  });

  it('does not use up the three downloads, nor they it', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await me.post('/exports/mine').expect(201);
    for (let i = 0; i < 3; i++) {
      await me.post('/exports', { assetIds: [id], format: 'original' }).expect(201);
    }
    await me.post('/exports', { assetIds: [id], format: 'original' }).expect(429);
  });
});

describe('POST /exports/family', () => {
  it("packs family files and the caller's own private ones", async () => {
    const f = newFamily();
    const owner = await f.person('owner');
    const other = await f.person();
    await seed(owner, { visibility: 'private', size: 1 });
    await seed(other, { size: 20 });
    await seed(other, { visibility: 'private', size: 300 });
    const estimate = await owner.post('/exports/family/estimate').expect(200);
    expect(estimate.body).toEqual({ items: 2, bytes: 21, parts: 1 });
    const body = (await owner.post('/exports/family').expect(201)).body as ExportBody;
    expect(body).toMatchObject({ kind: 'family', total: 2 });
    expect(body.name).toMatch(/^family-archive-/);
  });

  it.each(['member', 'viewer'])('a %s cannot ask for it', async (role) => {
    const who = await newFamily().person(role);
    await seed(who);
    await who.post('/exports/family').expect(403);
    await who.post('/exports/family/estimate').expect(403);
  });

  it('an admin with a password and no 2FA gets TWO_FACTOR_REQUIRED', async () => {
    const admin = await newFamily().person('admin');
    await seed(admin);
    await givePassword(db, admin.ctx.userId);
    const res = await admin.post('/exports/family').expect(403);
    expect(res.body.code).toBe('TWO_FACTOR_REQUIRED');
  });

  it('is audited without counts; one of my own is not', async () => {
    const owner = await newFamily().person('owner');
    await seed(owner, { visibility: 'private' });
    await owner.post('/exports/mine').expect(201);
    expect(await events(owner)).toEqual([]);
    const first = (await owner.get('/exports')).body.items[0] as ExportBody;
    await owner.del(`/exports/${first.id}`).expect(204);
    await owner.post('/exports/family').expect(201);
    expect(await events(owner)).toEqual([
      {
        actorId: owner.ctx.userId,
        targetType: 'family',
        targetId: owner.ctx.familyId,
        params: {},
      },
    ]);
  });
});

describe('a role change', () => {
  it('that takes away archive:export takes the finished family archive, and only it', async () => {
    const family = newFamily();
    const owner = await family.person('owner');
    const admin = await family.person('admin');
    await seed(admin);
    const ready = async (path: string) => {
      const { id } = (await admin.post(path).expect(201)).body as ExportBody;
      await app.get(FamilyDb).run(admin.ctx, async (trx) => {
        const expiresAt = new Date(Date.now() + 86_400_000);
        await trx
          .updateTable('export')
          .set({ status: 'ready', expiresAt })
          .where('id', '=', id)
          .execute();
        await trx
          .updateTable('exportPart')
          .set({ status: 'ready', storageKey: `test/${id}` })
          .where('exportId', '=', id)
          .execute();
      });
      return id;
    };
    const all = await ready('/exports/family');
    const mine = await ready('/exports/mine');
    const { id } = await db
      .selectFrom('member')
      .select('id')
      .where('organizationId', '=', admin.ctx.familyId)
      .where('userId', '=', admin.ctx.userId)
      .executeTakeFirstOrThrow();

    await owner.post(`/family/members/${id}/role`, { role: 'owner' }).expect(200);
    await admin.get(`/exports/${all}/parts/1/file`).expect(302);

    await owner.post(`/family/members/${id}/role`, { role: 'member' }).expect(200);
    const res = await admin.get(`/exports/${all}/parts/1/file`).expect(404);
    expect(res.body.code).toBe('EXPORT_NOT_FOUND');
    await admin.get(`/exports/${mine}/parts/1/file`).expect(302);
    const keys = await app
      .get(FamilyDb)
      .run(admin.ctx, (trx) => trx.selectFrom('orphanObject').select('storageKey').execute());
    expect(keys.map((k) => k.storageKey)).toEqual([`test/${all}`]);
  });
});

describe('GET /exports/:id/parts/:n/file', () => {
  async function asked(who: Person): Promise<ExportBody> {
    await seed(who);
    return (await who.post('/exports/mine').expect(201)).body as ExportBody;
  }

  it('redirects to a ready part, named after the export and its number', async () => {
    const me = await newFamily().person();
    const { id, name } = await asked(me);
    await app
      .get(FamilyDb)
      .run(me.ctx, (trx) =>
        trx
          .updateTable('exportPart')
          .set({ status: 'ready', storageKey: 'exports/x.zip', size: 5 })
          .where('exportId', '=', id)
          .execute(),
      );
    const res = await me.get(`/exports/${id}/parts/1/file`).expect(302);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(decodeURIComponent(res.headers['location']!)).toContain(`${name}-1.zip`);
  });

  it('a part not built yet is EXPORT_NOT_READY', async () => {
    const me = await newFamily().person();
    const { id } = await asked(me);
    const res = await me.get(`/exports/${id}/parts/1/file`).expect(409);
    expect(res.body.code).toBe('EXPORT_NOT_READY');
  });

  it("another member's part, a missing one and a bad number are EXPORT_NOT_FOUND", async () => {
    const f = newFamily();
    const me = await f.person();
    const owner = await f.person('owner');
    const { id } = await asked(me);
    for (const [who, n] of [
      [owner, '1'],
      [me, '2'],
      [me, 'x'],
      [me, '99999999999999'],
    ] as const) {
      const res = await who.get(`/exports/${id}/parts/${n}/file`).expect(404);
      expect(res.body.code).toBe('EXPORT_NOT_FOUND');
    }
  });

  it('the one-file route answers EXPORT_IN_PARTS', async () => {
    const me = await newFamily().person();
    const { id } = await asked(me);
    const res = await me.get(`/exports/${id}/file`).expect(409);
    expect(res.body.code).toBe('EXPORT_IN_PARTS');
  });
});
