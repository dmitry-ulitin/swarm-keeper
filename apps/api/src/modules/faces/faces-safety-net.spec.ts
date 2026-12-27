import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
import { CROP_FACE, FACES_SOON, FACE_MODEL, FIND_FACES, GROUP_FACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { FacesSafetyNet } from './faces-safety-net.js';
import { FakeEngine, faceKit } from './testing.js';
import { vectorBytes } from './vectors.js';

const DAY = 24 * 60 * 60 * 1000;

// A run walks every family there is, those the specs before this one left in the database too: in
// the whole suite that is over 5 s.
describe('FacesSafetyNet', { timeout: 60_000 }, () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const kit = faceKit(() => ({ app, db, auth }));
  const { newFamily, seed, seedFace } = kit;
  const now = new Date();

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
  });
  afterAll(() => app.close());
  afterEach(() => vi.unstubAllEnvs());

  const run = (at = now) => app.get(FacesSafetyNet).run(at);
  const jobsFor = async (blobId: string) =>
    (
      await sql`select 1 from pgboss.job
        where name = ${FIND_FACES} and data->>'blobId' = ${blobId}`.execute(db)
    ).rows.length;
  const set = (who: Person, blobId: string, values: Record<string, unknown>) =>
    app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx.updateTable('blob').set(values).where('id', '=', blobId).execute(),
      );
  const statusOf = (who: Person, blobId: string) =>
    app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .selectFrom('blob')
          .select(['facesStatus', 'facesError', 'facesModel'])
          .where('id', '=', blobId)
          .executeTakeFirstOrThrow(),
      );

  it('asks for photos nobody asked about, and leaves everything else alone', async () => {
    const a = await newFamily().person();
    const photo = await seed(a);
    const others = [
      await seed(a, { kind: 'document' }),
      await seed(a, { kind: 'video' }),
      await seed(a, { deleted: true }),
      await seed(a, { failed: true }),
    ];
    await run();
    expect((await statusOf(a, photo.blobId)).facesStatus).toBe('pending');
    expect(await jobsFor(photo.blobId)).toBe(1);
    for (const other of others) {
      expect((await statusOf(a, other.blobId)).facesStatus).toBeNull();
      expect(await jobsFor(other.blobId)).toBe(0);
    }
  });

  it('asks again for those of another model, looked at or failed', async () => {
    const a = await newFamily().person();
    const [ready, failed, current, currentFailed] = [
      await seed(a),
      await seed(a),
      await seed(a),
      await seed(a),
    ];
    await set(a, ready.blobId, { facesStatus: 'ready', facesModel: 'former' });
    await set(a, failed.blobId, { facesStatus: 'failed', facesModel: 'former' });
    await set(a, current.blobId, { facesStatus: 'ready', facesModel: FACE_MODEL });
    await set(a, currentFailed.blobId, { facesStatus: 'failed', facesModel: FACE_MODEL });
    await run();
    for (const { blobId } of [ready, failed]) {
      expect(await statusOf(a, blobId)).toMatchObject({ facesStatus: 'pending' });
      expect(await jobsFor(blobId)).toBe(1);
    }
    expect((await statusOf(a, current.blobId)).facesStatus).toBe('ready');
    expect((await statusOf(a, currentFailed.blobId)).facesStatus).toBe('failed');
  });

  it('goes through more photos than one batch, two runs at once', async () => {
    const a = await newFamily().person();
    const ids = await app.get(FamilyDb).run(a.ctx, async (trx) => {
      const { rows } = await sql<{ id: string }>`with b as (
          insert into blob (family_id, sha256, size, mime, storage_key, processing_status)
          select ${a.ctx.familyId}::uuid, encode(sha256(n::text::bytea), 'hex'), 1, 'image/jpeg', 'k', 'ready'
          from generate_series(1, 1001) n returning id)
        insert into asset (family_id, owner_id, blob_id, kind, original_name, status)
        select ${a.ctx.familyId}::uuid, ${a.ctx.userId}::uuid, id, 'photo', 'a.jpg', 'ready' from b
        returning blob_id as id`.execute(trx);
      return rows.map((r) => r.id);
    });
    // Two workers starting together ask once all the same.
    await Promise.all([run(), run()]);
    const { rows } = await sql<{ n: number }>`select count(*)::int as n
      from pgboss.job where name = ${FIND_FACES}
        and data->>'familyId' = ${a.ctx.familyId}`.execute(db);
    expect(rows[0].n).toBe(ids.length);
  });

  it('asks behind what people upload and restore, for those never asked and for lost ones', async () => {
    const a = await newFamily().person();
    const [never, lost] = [await seed(a), await seed(a)];
    await set(a, lost.blobId, { facesStatus: 'pending', facesRequestedAt: now });
    await run();
    const { rows } = await sql<{ blobId: string; priority: number }>`select
        data->>'blobId' as "blobId", priority from pgboss.job
      where name = ${FIND_FACES} and data->>'familyId' = ${a.ctx.familyId}`.execute(db);
    expect(new Set(rows.map((r) => r.blobId))).toEqual(new Set([never.blobId, lost.blobId]));
    // Theirs are FACES_SOON.
    for (const { priority } of rows) expect(priority).toBeLessThan(FACES_SOON.priority);
  });

  it('queues a pending one again when its job is lost, once', async () => {
    const a = await newFamily().person();
    const lost = await seed(a);
    const waiting = await seed(a);
    for (const { blobId } of [lost, waiting]) {
      await set(a, blobId, { facesStatus: 'pending', facesRequestedAt: now });
    }
    await app.get(FamilyDb).run(a.ctx, (trx) =>
      app.get(JobsService).send(trx, FIND_FACES, {
        familyId: a.ctx.familyId,
        blobId: waiting.blobId,
      }),
    );
    await run();
    await run();
    expect(await jobsFor(lost.blobId)).toBe(1);
    expect(await jobsFor(waiting.blobId)).toBe(1);
  });

  /** Asked for `age` ago; with a job in `job`'s state, or with none. */
  async function pending(
    who: Person,
    age: number,
    job?: 'created' | 'failed',
    output: object = { value: { message: 'job timed out' } },
  ) {
    const { blobId } = await seed(who);
    await set(who, blobId, {
      facesStatus: 'pending',
      facesRequestedAt: new Date(now.getTime() - age),
    });
    if (job) {
      await app
        .get(FamilyDb)
        .run(who.ctx, (trx) =>
          app.get(JobsService).send(trx, FIND_FACES, { familyId: who.ctx.familyId, blobId }),
        );
    }
    if (job === 'failed') {
      // By default as pg-boss leaves a job whose worker was killed on every attempt.
      await sql`update pgboss.job set state = 'failed', completed_on = now(),
          output = ${JSON.stringify(output)}::jsonb
        where name = ${FIND_FACES} and data->>'blobId' = ${blobId}`.execute(db);
    }
    return blobId;
  }

  it('gives up on a photo asked for over 3 days ago whose job failed', async () => {
    const a = await newFamily().person();
    const old = await pending(a, 3 * DAY + 60_000, 'failed');
    const young = await pending(a, 3 * DAY - 60_000, 'failed');
    const queued = await pending(a, 9 * DAY, 'created');
    await run();
    expect(await statusOf(a, old)).toEqual({
      facesStatus: 'failed',
      facesError: 'FACES_FAILED',
      facesModel: FACE_MODEL,
    });
    expect((await statusOf(a, young)).facesStatus).toBe('pending');
    expect(await jobsFor(young)).toBe(2);
    expect((await statusOf(a, queued)).facesStatus).toBe('pending');
    expect(await jobsFor(queued)).toBe(1);
    // Failed by the current model: the next night does not ask again.
    await run();
    expect((await statusOf(a, old)).facesStatus).toBe('failed');
  });

  it('gives up on one that took too long each time, and never on one whose attempts broke off', async () => {
    const a = await newFamily().person();
    const slow = await pending(a, 9 * DAY, 'failed', {
      message: 'handler execution exceeded 600s',
    });
    // The storage was away, say: the photo is not at fault, however long it was.
    const away = await pending(a, 9 * DAY, 'failed', { message: 'connect ECONNREFUSED' });
    await run();
    expect((await statusOf(a, slow)).facesStatus).toBe('failed');
    expect((await statusOf(a, away)).facesStatus).toBe('pending');
    expect(await jobsFor(away)).toBe(2);
  });

  it('looks again at a failed photo 30 days after the last try', async () => {
    const a = await newFamily().person();
    const failed = async (age: number) => {
      const { blobId } = await seed(a);
      await set(a, blobId, {
        ...{ facesStatus: 'failed', facesError: 'FACES_FAILED', facesModel: FACE_MODEL },
        facesRequestedAt: new Date(now.getTime() - age),
      });
      return blobId;
    };
    const [old, young] = [await failed(30 * DAY + 60_000), await failed(30 * DAY - 60_000)];
    const givenUp = await pending(a, 40 * DAY, 'failed');
    await run();
    expect((await statusOf(a, old)).facesStatus).toBe('pending');
    expect(await jobsFor(old)).toBe(1);
    expect((await statusOf(a, young)).facesStatus).toBe('failed');
    // Counted from when it was given up on, not from when it was asked for.
    expect((await statusOf(a, givenUp)).facesStatus).toBe('failed');
  });

  it('never gives up on a photo nobody could look at: its job was dropped unstarted', async () => {
    const a = await newFamily().person();
    const drop = () =>
      sql`delete from pgboss.job where name = ${FIND_FACES}
        and data->>'familyId' = ${a.ctx.familyId}`.execute(db);
    const tried = await pending(a, 9 * DAY, 'failed');
    const never = await pending(a, 9 * DAY);
    vi.stubEnv('FACE_MODELS_DIR', '/nowhere');
    await run();
    for (const blobId of [tried, never]) {
      expect((await statusOf(a, blobId)).facesStatus).toBe('pending');
      const { facesRequestedAt } = await app
        .get(FamilyDb)
        .run(a.ctx, (trx) =>
          trx
            .selectFrom('blob')
            .select('facesRequestedAt')
            .where('id', '=', blobId)
            .executeTakeFirstOrThrow(),
        );
      expect(facesRequestedAt).toEqual(now);
    }
    expect(await jobsFor(never)).toBe(1);

    // The models come long after the last run without them, and after pg-boss dropped the jobs.
    await drop();
    vi.unstubAllEnvs();
    await run(new Date(now.getTime() + 20 * DAY));
    for (const blobId of [tried, never]) {
      expect((await statusOf(a, blobId)).facesStatus).toBe('pending');
      expect(await jobsFor(blobId)).toBe(1);
    }
  });

  it('asks for the pictures of drawn faces that have none, once', async () => {
    const a = await newFamily().person();
    const drawn = (assetId: string, o = {}) => seedFace(a, assetId, { drawn: true, ...o });
    const photo = await seed(a);
    const without = await seed(a);
    for (const { blobId } of [photo, without]) {
      await set(a, blobId, { facesStatus: 'ready', facesModel: FACE_MODEL });
    }
    const preview = (blobId: string) =>
      app.get(FamilyDb).run(a.ctx, (trx) =>
        trx
          .insertInto('blobDerivative')
          .values({
            ...{ familyId: a.ctx.familyId, blobId, kind: 'preview_1440' },
            ...{ storageKey: 'p', mime: 'image/webp', width: 1, height: 1, size: 1 },
          })
          .execute(),
      );
    await preview(photo.blobId);
    const trashed = await seed(a, { deleted: true });
    await preview(trashed.blobId);
    const lost = [
      await drawn(photo.id),
      await drawn(photo.id, { state: 'named', person: await kit.seedPerson(a, 'Anna') }),
    ];
    await drawn(photo.id, { pictureKey: 'there' });
    await drawn(photo.id, { state: 'deleted' });
    await drawn(without.id);
    await drawn(trashed.id);
    await seedFace(a, photo.id);
    vi.stubEnv('FACE_MODELS_DIR', '/nowhere');
    await run();
    await run();
    const crops = async () => (await kit.jobsOf(a, CROP_FACE)).map((job) => job['faceId']).sort();
    expect(await crops()).toEqual([...lost].sort());

    // One that failed is asked for again.
    await sql`update pgboss.job set state = 'failed' where name = ${CROP_FACE}
      and data->>'faceId' = ${lost[0]}`.execute(db);
    await run();
    expect(await crops()).toEqual([...lost, lost[0]].sort());
  });

  it('asks for grouping where faces wait or averages are stale, and nowhere else', async () => {
    const people = [];
    for (let i = 0; i < 5; i++) people.push(await newFamily().person());
    const [waits, person, group, drawn, trashed] = people;
    await seedFace(waits, (await seed(waits)).id);
    await seedFace(drawn, (await seed(drawn)).id, { drawn: true });
    await seedFace(trashed, (await seed(trashed, { deleted: true })).id);
    await app
      .get(FamilyDb)
      .run(person.ctx, (trx) =>
        trx
          .insertInto('person')
          .values({ familyId: person.ctx.familyId, name: 'Anna', facesStale: true })
          .execute(),
      );
    await app.get(FamilyDb).run(group.ctx, (trx) =>
      trx
        .insertInto('faceGroup')
        .values({
          familyId: group.ctx.familyId,
          vector: vectorBytes(kit.vector(1)),
          ...{ size: 1, model: FACE_MODEL, stale: true },
        })
        .execute(),
    );
    await run();
    const grouping = async (who: Person) =>
      (
        await sql`select 1 from pgboss.job where name = ${GROUP_FACES}
          and data->>'familyId' = ${who.ctx.familyId}`.execute(db)
      ).rows.length;
    expect(await Promise.all(people.map(grouping))).toEqual([1, 1, 1, 0, 0]);
  });

  it('forgets what could be undone after a day', async () => {
    const a = await newFamily().person();
    await app.get(FamilyDb).run(a.ctx, (trx) =>
      trx
        .insertInto('faceAction')
        .values(
          [DAY + 60_000, DAY - 60_000].map((age) => ({
            familyId: a.ctx.familyId,
            actorId: a.ctx.userId,
            kind: 'name',
            before: '[]',
            createdAt: new Date(now.getTime() - age),
          })),
        )
        .execute(),
    );
    await run();
    const left = await app
      .get(FamilyDb)
      .run(a.ctx, (trx) => trx.selectFrom('faceAction').select('createdAt').execute());
    expect(left).toEqual([{ createdAt: new Date(now.getTime() - DAY + 60_000) }]);
  });
});
