import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import { faceKit } from '../faces/testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { FACE_MODEL, releaseFaces, requestFaces, spreadFaces } from './face-request.js';
import { FIND_FACES, GROUP_FACES } from './jobs.js';
import type { Person } from './people.testing.js';
import { ProcessBlob } from './process-blob.js';
import { startArchiveApp } from './testing.js';

describe('requestFaces', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const { newFamily, seed, seedFace, upload } = faceKit(() => ({ app, db, auth }));

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
  });
  afterAll(() => app.close());

  const run = <T>(who: Person, fn: (trx: Transaction<DB>) => Promise<T>) =>
    app.get(FamilyDb).run(who.ctx, fn);
  const request = (who: Person, blobIds: string[], now?: Date) =>
    run(who, (trx) => requestFaces(trx, app.get(JobsService), who.ctx.familyId, blobIds, { now }));
  const set = (who: Person, blobId: string, values: Record<string, unknown>) =>
    run(who, (trx) => trx.updateTable('blob').set(values).where('id', '=', blobId).execute());
  const blobOf = (who: Person, blobId: string) =>
    run(who, (trx) =>
      trx
        .selectFrom('blob')
        .select(['facesStatus', 'facesError', 'facesRequestedAt'])
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
    );
  const count = async (name: string, who: Person) =>
    (
      await sql`select 1 from pgboss.job
        where name = ${name} and data->>'familyId' = ${who.ctx.familyId}`.execute(db)
    ).rows.length;

  const card = (who: Person, name: string) =>
    run(who, async (trx) => {
      const { id } = await trx
        .insertInto('person')
        .values({ familyId: who.ctx.familyId, name })
        .returning('id')
        .executeTakeFirstOrThrow();
      return id;
    });
  /** The people whose averages are to be made again. */
  const stale = async (who: Person) =>
    (
      await run(who, (trx) =>
        trx.selectFrom('person').select('id').where('facesStale', '=', true).execute(),
      )
    ).map((p) => p.id);

  it('asks for ready blobs of live photos, never looked at or by another model', async () => {
    const a = await newFamily().person();
    const fresh = await seed(a);
    const former = await seed(a);
    await set(a, former.blobId, {
      facesStatus: 'failed',
      facesError: 'FACES_FAILED',
      facesModel: 'former',
    });
    const unprocessed = await seed(a);
    await set(a, unprocessed.blobId, { processingStatus: 'pending' });
    const others = [
      unprocessed,
      await seed(a, { kind: 'document' }),
      await seed(a, { kind: 'video' }),
      await seed(a, { deleted: true }),
    ];
    const now = new Date('2026-12-20T10:00:00Z');
    await request(
      a,
      [fresh, former, ...others].map((o) => o.blobId),
      now,
    );
    for (const { blobId } of [fresh, former]) {
      expect(await blobOf(a, blobId)).toEqual({
        facesStatus: 'pending',
        facesError: null,
        facesRequestedAt: now,
      });
    }
    for (const { blobId } of others) expect((await blobOf(a, blobId)).facesStatus).toBeNull();
    expect(await count(FIND_FACES, a)).toBe(2);
    await request(a, [fresh.blobId, former.blobId]);
    expect(await count(FIND_FACES, a)).toBe(2);
    expect(await count(GROUP_FACES, a)).toBe(0);
  });

  it('gives a photo the faces of a blob looked at already, and asks for one grouping', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const copies: { id: string; blobId: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const mine = await seed(a);
      await seedFace(a, mine.id, { state: 'deleted' });
      copies.push(await seed(b, { blobId: mine.blobId }));
    }
    await request(
      b,
      copies.map((c) => c.blobId),
    );
    const faces = await run(b, (trx) =>
      trx
        .selectFrom('face')
        .select(['assetId', 'state', 'placedAt'])
        .where(
          'assetId',
          'in',
          copies.map((c) => c.id),
        )
        .execute(),
    );
    // What A deleted on their copy is not deleted on B's.
    expect(faces.map((f) => [f.state, f.placedAt])).toEqual([
      ['open', null],
      ['open', null],
    ]);
    expect(await count(GROUP_FACES, b)).toBe(1);
    expect(await count(FIND_FACES, b)).toBe(0);
  });

  it('marks a person stale whose face was found again by another model', async () => {
    const a = await newFamily().person();
    const mine = await seed(a);
    const [anna, vera] = [await card(a, 'Anna'), await card(a, 'Vera')];
    await seedFace(a, mine.id, { person: anna });
    await seedFace(a, (await seed(a)).id, { person: vera });
    // Lost its vector while the photo was a document, say; the same place is found by the new one.
    await run(a, async (trx) => {
      const { id, ...row } = await trx
        .selectFrom('blobFace')
        .selectAll()
        .where('blobId', '=', mine.blobId)
        .executeTakeFirstOrThrow();
      await trx.deleteFrom('blobFace').where('id', '=', id).execute();
      await trx.insertInto('blobFace').values(row).execute();
      await spreadFaces(trx, a.ctx.familyId, mine.blobId);
    });
    expect(await stale(a)).toEqual([anna]);
  });

  it('waits for a run that is settling the blob, and then gives its faces', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const mine = await seed(a);
    await set(a, mine.blobId, { facesStatus: 'pending' });
    const doc = await seed(b, { kind: 'document', blobId: mine.blobId });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const started = new Promise<void>((resolve) => (locked = resolve));
    const settling = run(a, async (trx) => {
      await trx.selectFrom('blob').select('id').where('id', '=', mine.blobId).forUpdate().execute();
      await trx
        .insertInto('blobFace')
        .values({
          familyId: a.ctx.familyId,
          blobId: mine.blobId,
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          score: 0.9,
          vector: Buffer.alloc(2048),
          model: FACE_MODEL,
          pictureKey: 'k',
        })
        .execute();
      await trx
        .updateTable('blob')
        .set({ facesStatus: 'ready', facesModel: FACE_MODEL })
        .where('id', '=', mine.blobId)
        .execute();
      expect(await spreadFaces(trx, a.ctx.familyId, mine.blobId)).toEqual([mine.id]);
      locked();
      await held;
    });
    await started;
    const switched = b
      .post('/assets/kind', { ids: [doc.id], kind: 'photo' })
      .expect(200)
      .then();
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await Promise.all([settling, switched]);
    const faces = await run(b, (trx) =>
      trx.selectFrom('face').select('id').where('assetId', '=', doc.id).execute(),
    );
    expect(faces).toHaveLength(1);
  });

  /**
   * Runs `both` while the blob is held under FOR SHARE, until both wait for a lock: whatever they
   * can take beside it, both have. Then lets them go on together.
   */
  async function atOnce(who: Person, blobId: string, both: () => Promise<unknown>[]) {
    let going: Promise<unknown>[] = [];
    await run(who, async (trx) => {
      await trx.selectFrom('blob').select('id').where('id', '=', blobId).forShare().execute();
      going = both();
      going.forEach((one) => one.catch(() => undefined));
      await vi.waitFor(
        async () => {
          const { rows } = await sql`select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`.execute(db);
          expect(rows).toHaveLength(2);
        },
        { timeout: 4000, interval: 20 },
      );
    });
    await Promise.all(going);
  }

  it('two documents on one blob made photos at once: both are answered, one job', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const mine = await seed(a, { kind: 'document' });
    const theirs = await seed(b, { kind: 'document', blobId: mine.blobId });
    await atOnce(a, mine.blobId, () => [
      a
        .post('/assets/kind', { ids: [mine.id], kind: 'photo' })
        .expect(200)
        .then(),
      b
        .post('/assets/kind', { ids: [theirs.id], kind: 'photo' })
        .expect(200)
        .then(),
    ]);
    expect((await blobOf(a, mine.blobId)).facesStatus).toBe('pending');
    expect(await count(FIND_FACES, a)).toBe(1);
  });

  it('two uploads of bytes only a document used, verified at once: one job', async () => {
    const family = newFamily();
    const doc = await upload(await family.person(), 'no-exif.jpg', 'image/jpeg', 'document');
    const a = await family.person();
    const b = await family.person();
    await set(a, doc.blobId, { processingStatus: 'ready' });
    await atOnce(a, doc.blobId, () => [upload(a, 'no-exif.jpg'), upload(b, 'no-exif.jpg')]);
    expect((await blobOf(a, doc.blobId)).facesStatus).toBe('pending');
    expect(await count(FIND_FACES, a)).toBe(1);
  });

  describe('photos of a first pass over the archive, and what people do meanwhile', () => {
    /** The family's jobs in the order a worker takes them. */
    const order = async (who: Person) =>
      (
        await sql<{ blobId: string }>`select data->>'blobId' as "blobId" from pgboss.job
          where name = ${FIND_FACES} and data->>'familyId' = ${who.ctx.familyId}
          order by priority desc, created_on`.execute(db)
      ).rows.map((r) => r.blobId);
    /** What the safety net does. */
    const backlog = async (who: Person, blobIds: string[]) => {
      for (const id of blobIds) {
        await run(who, (trx) =>
          requestFaces(trx, app.get(JobsService), who.ctx.familyId, [id], { backlog: true }),
        );
      }
    };

    it('an upload is looked at before them', async () => {
      const a = await newFamily().person();
      const old = [await seed(a), await seed(a), await seed(a)].map((p) => p.blobId);
      await backlog(a, old);
      const { blobId } = await upload(a, 'no-exif.jpg');
      await app.get(ProcessBlob).run({ familyId: a.ctx.familyId, blobId });
      expect(await order(a)).toEqual([blobId, ...old]);
    });

    it('one of them that is restored is looked at before the rest, asked for once more', async () => {
      const a = await newFamily().person();
      const old = [await seed(a), await seed(a), await seed(a)];
      const ids = old.map((p) => p.blobId);
      await backlog(a, ids);
      for (let again = 0; again < 2; again++) {
        await a.post('/assets/delete', { ids: [old[1].id] }).expect(200);
        await a.post('/assets/restore', { ids: [old[1].id] }).expect(200);
      }
      // The one it had stays last, and will find nothing left to do.
      expect(await order(a)).toEqual([ids[1], ...ids]);
      // The safety net finds each of them has its job.
      await backlog(a, ids);
      expect(await order(a)).toHaveLength(4);
    });
  });

  it('releases faces: open ones wait, and what named and grouped ones told is stale', async () => {
    const a = await newFamily().person();
    const [anna, vera] = [await card(a, 'Anna'), await card(a, 'Vera')];
    const group = async () =>
      run(a, (trx) =>
        trx
          .insertInto('faceGroup')
          .values({
            familyId: a.ctx.familyId,
            vector: Buffer.alloc(2048),
            ...{ size: 1, model: FACE_MODEL },
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
    const [mine, others] = [await group(), await group()];
    const photo = await seed(a);
    const released = [
      await seedFace(a, photo.id, { group: mine.id }),
      await seedFace(a, photo.id, { suggested: vera }),
    ];
    const named = await seedFace(a, photo.id, { person: anna });
    const deleted = await seedFace(a, photo.id, { state: 'deleted', placedAt: new Date() });
    const other = await seedFace(a, (await seed(a)).id, { group: others.id });
    const faces = () => run(a, (trx) => trx.selectFrom('face').selectAll().orderBy('id').execute());
    const before = new Map((await faces()).map((f) => [f.id, f]));
    await run(a, (trx) => releaseFaces(trx, app.get(JobsService), a.ctx.familyId, [photo.id]));
    const after = new Map((await faces()).map((f) => [f.id, f]));
    for (const id of released) {
      expect(after.get(id)).toMatchObject({
        ...{ state: 'open', groupId: null, suggestedId: null, similarity: null, placedAt: null },
      });
    }
    for (const id of [named, deleted, other]) expect(after.get(id)).toEqual(before.get(id));
    expect(await stale(a)).toEqual([anna]);
    const groups = await run(a, (trx) =>
      trx.selectFrom('faceGroup').select('id').where('stale', '=', true).execute(),
    );
    expect(groups).toEqual([mine]);
    expect(await count(GROUP_FACES, a)).toBe(1);

    await run(a, (trx) => releaseFaces(trx, app.get(JobsService), a.ctx.familyId, []));
    const plain = await seed(a);
    await run(a, (trx) => releaseFaces(trx, app.get(JobsService), a.ctx.familyId, [plain.id]));
    expect(await count(GROUP_FACES, a)).toBe(1);
  });

  it('a restored photo is looked at if it never was; a restored document is not', async () => {
    const a = await newFamily().person();
    const photo = await seed(a, { deleted: true });
    const doc = await seed(a, { kind: 'document', deleted: true });
    await a.post('/assets/restore', { ids: [photo.id, doc.id] }).expect(200);
    expect((await blobOf(a, photo.blobId)).facesStatus).toBe('pending');
    expect((await blobOf(a, doc.blobId)).facesStatus).toBeNull();
    expect(await count(FIND_FACES, a)).toBe(1);
  });
});
