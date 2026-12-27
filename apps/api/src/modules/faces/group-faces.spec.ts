import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
import { GROUP_FACES, requestGrouping } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { PurgeExpired } from '../assets/trash/purge-expired.js';
import { purgeAssets } from '../assets/trash/purge.service.js';
import type { Auth } from '../identity/create-auth.js';
import { addMember, clientIp, createInvitation } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { similarity } from './engine/face-engine.js';
import { GroupFaces } from './group-faces.js';
import { SUGGEST_AT } from './grouping.js';
import { FakeEngine, type FaceSeed, faceKit } from './testing.js';
import { vectorBytes, vectorOf } from './vectors.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = faceKit(() => ({ app, db, auth }));
const { newFamily, seed, seedFace, vector } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
});
afterAll(() => app.close());

/** Two of one person are alike by 0.8, and one is alike the person's own vector by 0.89. */
const NOISE = 0.5;

const inFamily = <T>(who: Person, fn: (trx: Transaction<DB>) => Promise<T>) =>
  app.get(FamilyDb).run(who.ctx, fn);
const run = (who: Person) => app.get(GroupFaces).run({ familyId: who.ctx.familyId });
const faceOf = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('face').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
  );
const facesOf = (who: Person, ids: string[]) => Promise.all(ids.map((id) => faceOf(who, id)));
const allFaces = (who: Person) =>
  inFamily(who, (trx) => trx.selectFrom('face').selectAll().orderBy('id').execute());
const groupsOf = (who: Person) =>
  inFamily(who, (trx) => trx.selectFrom('faceGroup').selectAll().orderBy('id').execute());
const averagesOf = (who: Person) =>
  inFamily(who, (trx) => trx.selectFrom('facePrototype').selectAll().orderBy('id').execute());
const sent = async (who: Person) =>
  (
    await sql`select 1 from pgboss.job
      where name = ${GROUP_FACES} and data->>'familyId' = ${who.ctx.familyId}`.execute(db)
  ).rows.length;
const personOf = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('person').selectAll().where('id', '=', id).executeTakeFirstOrThrow(),
  );

/** A face on a photo of its own. */
async function face(
  who: Person,
  o: FaceSeed & { visibility?: 'private' | 'family'; deleted?: boolean } = {},
) {
  const photo = await seed(who, { visibility: o.visibility, deleted: o.deleted });
  return { id: await seedFace(who, photo.id, o), assetId: photo.id };
}
const faces = async (
  who: Person,
  n: number,
  seedOf: number,
  o: Parameters<typeof face>[1] = {},
) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push((await face(who, { ...o, vector: vector(seedOf, NOISE) })).id);
  }
  return ids;
};

const card = (who: Person, name: string, facesStale = true) =>
  inFamily(who, async (trx) => {
    const { id } = await trx
      .insertInto('person')
      .values({ familyId: who.ctx.familyId, name, facesStale })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  });

/** As an answer does: the faces get the name, the groups they leave and the person are stale. */
const name = (who: Person, ids: string[], personId: string) =>
  inFamily(who, async (trx) => {
    await trx
      .updateTable('faceGroup')
      .set({ stale: true })
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('face')
          .select('groupId')
          .where('id', 'in', ids)
          .where('groupId', 'is not', null)
          .$narrowType<{ groupId: string }>(),
      )
      .execute();
    await trx
      .updateTable('face')
      .set({ state: 'named', personId, groupId: null, suggestedId: null, similarity: null })
      .where('id', 'in', ids)
      .execute();
    await trx.updateTable('person').set({ facesStale: true }).where('id', '=', personId).execute();
  });

const refuse = (who: Person, faceId: string, personId: string) =>
  inFamily(who, (trx) =>
    trx
      .insertInto('faceRefusal')
      .values({ familyId: who.ctx.familyId, faceId, personId })
      .execute(),
  );

/** Alike `like` by `by`, and nobody else. */
function alike(like: Float32Array, by: number, seedOf: number): Float32Array {
  const other = vector(seedOf);
  const along = similarity(like, other);
  const apart = other.map((v, i) => v - along * like[i]);
  const length = Math.hypot(...apart);
  return like.map((v, i) => by * v + (Math.sqrt(1 - by * by) * apart[i]) / length);
}

const show = (who: Person, ids: string[], visibility: 'private' | 'family') =>
  who.post('/assets/visibility', { ids, visibility }).expect(200);

/** Holds what `lock` locks while `fn` runs, then lets it go. */
async function whileLocked(
  who: Person,
  lock: (trx: Transaction<DB>) => Promise<unknown>,
  fn: () => Promise<void>,
) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const ready = new Promise<void>((resolve) => (locked = resolve));
  const holder = inFamily(who, async (trx) => {
    await lock(trx);
    locked();
    await held;
  });
  await ready;
  try {
    await fn();
  } finally {
    release();
    await holder;
  }
}

describe('nameless faces', () => {
  it('alike ones come together, a stranger stays apart', async () => {
    const a = await newFamily().person();
    const three = await faces(a, 3, 1);
    const [stranger] = await faces(a, 1, 2);
    const before = Date.now();
    await run(a);
    const placed = await facesOf(a, three);
    expect(new Set(placed.map((f) => f.groupId)).size).toBe(1);
    const alone = await faceOf(a, stranger);
    expect(alone.groupId).not.toBe(placed[0].groupId);
    const groups = await groupsOf(a);
    expect(groups.map((g) => [g.id, g.size, g.ownerId, g.stale])).toEqual(
      expect.arrayContaining([
        [placed[0].groupId, 3, null, false],
        [alone.groupId, 1, null, false],
      ]),
    );
    expect(groups).toHaveLength(2);
    for (const f of [...placed, alone]) {
      expect(f).toMatchObject({ state: 'open', suggestedId: null, personId: null });
      expect(f.placedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(f.similarity).toBeGreaterThan(0.5);
      // One moment for the whole run.
      expect(f.placedAt).toEqual(alone.placedAt);
    }
  });

  it('a later one joins the group there is', async () => {
    const a = await newFamily().person();
    const [first] = await faces(a, 1, 1);
    await run(a);
    const { groupId, placedAt } = await faceOf(a, first);
    const [later] = await faces(a, 1, 1);
    await run(a);
    expect((await faceOf(a, later)).groupId).toBe(groupId);
    expect((await faceOf(a, later)).placedAt!.getTime()).toBeGreaterThan(placedAt!.getTime());
    expect((await faceOf(a, first)).placedAt).toEqual(placedAt);
    expect((await groupsOf(a)).map((g) => g.size)).toEqual([2]);
  });

  it('running twice changes nothing, and asks for no other run', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    await face(a, { vector: vector(1), person: anna });
    await faces(a, 2, 1);
    await faces(a, 2, 2);
    await run(a);
    const before = [await allFaces(a), await groupsOf(a), await averagesOf(a)];
    await run(a);
    expect([await allFaces(a), await groupsOf(a), await averagesOf(a)]).toEqual(before);
    expect(await sent(a)).toBe(0);
  });

  it('two runs at once make one group', async () => {
    const a = await newFamily().person();
    await faces(a, 3, 1);
    await Promise.all([run(a), run(a)]);
    expect((await groupsOf(a)).map((g) => g.size)).toEqual([3]);
  });

  it('places 500 at a time and asks for another run', async () => {
    const a = await newFamily().person();
    const photo = await seed(a);
    await inFamily(a, async (trx) => {
      const rows = await trx
        .insertInto('blobFace')
        .values(
          Array.from({ length: 501 }, () => ({
            familyId: a.ctx.familyId,
            blobId: photo.blobId,
            ...{ x: 0.1, y: 0.1, w: 0.1, h: 0.1, score: 0.9 },
            vector: vectorBytes(vector(1)),
            model: 'buffalo_l',
            pictureKey: 'k',
          })),
        )
        .returning('id')
        .execute();
      await trx
        .insertInto('face')
        .values(
          rows.map(({ id }) => ({
            familyId: a.ctx.familyId,
            assetId: photo.id,
            blobFaceId: id,
            ...{ x: 0.1, y: 0.1, w: 0.1, h: 0.1, source: 'found' },
          })),
        )
        .execute();
    });
    await run(a);
    const rows = await allFaces(a);
    expect(rows.map((f) => f.placedAt !== null)).toEqual([...Array(500).fill(true), false]);
    expect(await sent(a)).toBe(1);
    await run(a);
    expect((await groupsOf(a)).map((g) => g.size)).toEqual([501]);
    // The one asked for, done.
    expect(await sent(a)).toBe(0);
  });

  it('one without a vector is never placed, and does not count as waiting', async () => {
    const a = await newFamily().person();
    const drawn = await face(a, { drawn: true });
    await run(a);
    expect(await faceOf(a, drawn.id)).toMatchObject({ groupId: null, placedAt: null });
    expect(await sent(a)).toBe(0);
    await faces(a, 1, 1);
    await run(a);
    expect((await faceOf(a, drawn.id)).placedAt).toBeNull();
    expect(await groupsOf(a)).toHaveLength(1);
    expect(await sent(a)).toBe(0);
  });

  it('a named or deleted one is left alone', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { person: anna, placedAt: null });
    const deleted = await face(a, { state: 'deleted' });
    const before = await facesOf(a, [named.id, deleted.id]);
    await run(a);
    expect(await facesOf(a, [named.id, deleted.id])).toEqual(before);
    expect(await groupsOf(a)).toEqual([]);
  });
});

describe('runs asked for one after another', () => {
  const ask = (who: Person, startAfter = 0) =>
    inFamily(who, (trx) =>
      requestGrouping(trx, app.get(JobsService), who.ctx.familyId, startAfter),
    );

  it('come together: one does what all those queued before it ask for', async () => {
    const family = newFamily();
    const [a, other] = [await family.person(), await newFamily().person()];
    await ask(other);
    const ids = await faces(a, 3, 1);
    for (const put of [0, 5, 5]) await ask(a, put);
    await run(a);
    for (const f of await facesOf(a, ids)) expect(f.placedAt).not.toBeNull();
    expect(await sent(a)).toBe(0);
    expect(await sent(other)).toBe(1);
    // Nothing to do is done as well.
    await ask(a);
    await run(a);
    expect(await sent(a)).toBe(0);
  });

  it('but not one that comes during a run, whose faces it may have missed', async () => {
    const a = await newFamily().person();
    await faces(a, 1, 1);
    await ask(a);
    const late: Promise<unknown>[] = [];
    const asked = vi
      .spyOn(app.get(JobsService), 'waiting')
      .mockImplementationOnce(async (...of) => {
        asked.mockRestore();
        const before = await app.get(JobsService).waiting(...of);
        late.push(ask(a, 5));
        await Promise.all(late);
        return before;
      });
    await run(a);
    expect(late).toHaveLength(1);
    expect(await sent(a)).toBe(1);
  });

  it('and one that fails leaves them in the queue', async () => {
    const a = await newFamily().person();
    await faces(a, 1, 1);
    await ask(a, 5);
    const jobs = app.get(JobsService);
    const drop = vi.spyOn(jobs, 'drop').mockRejectedValueOnce(new Error('killed'));
    await expect(run(a)).rejects.toThrow('killed');
    drop.mockRestore();
    expect(await sent(a)).toBe(1);
  });
});

describe('suggestions', () => {
  it('the nearer of two people is suggested, with no group, and nobody is named', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const vera = await card(a, 'Vera');
    const [va, vv] = [vector(1), alike(vector(1), 0.6, 2)];
    await face(a, { vector: va, person: anna });
    await face(a, { vector: vv, person: vera });
    const likeAnna = await face(a, { vector: alike(va, 0.9, 3) });
    const likeVera = await face(a, { vector: alike(vv, 0.9, 4) });
    await run(a);
    expect(await faceOf(a, likeAnna.id)).toMatchObject({
      ...{ state: 'open', suggestedId: anna, groupId: null, personId: null },
      similarity: expect.closeTo(0.9, 2),
      placedAt: expect.any(Date),
    });
    expect((await faceOf(a, likeVera.id)).suggestedId).toBe(vera);
    expect(await groupsOf(a)).toEqual([]);
  });

  it('a refused person is not: the next one is, or the face goes to a group', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const vera = await card(a, 'Vera');
    const near = vector(1);
    await face(a, { vector: near, person: anna });
    await face(a, { vector: alike(near, 0.6, 2), person: vera });
    const [one, both] = [
      await face(a, { vector: near }),
      await face(a, { vector: alike(near, 0.95, 3) }),
    ];
    await refuse(a, one.id, anna);
    await refuse(a, both.id, anna);
    await refuse(a, both.id, vera);
    await run(a);
    expect(await faceOf(a, one.id)).toMatchObject({ suggestedId: vera, groupId: null });
    expect(await faceOf(a, both.id)).toMatchObject({
      suggestedId: null,
      groupId: expect.any(String),
    });
    // Nor after that person's averages were made again.
    await name(a, [(await face(a, { vector: near })).id], anna);
    await run(a);
    expect((await faceOf(a, one.id)).suggestedId).toBe(vera);
    expect((await faceOf(a, both.id)).suggestedId).toBeNull();
  });

  it('follow a naming: matching faces leave their groups, and an emptied group goes', async () => {
    const a = await newFamily().person();
    const mine = await faces(a, 3, 1);
    const other = await faces(a, 2, 2);
    await run(a);
    const [g1, g2] = [(await faceOf(a, mine[0])).groupId!, (await faceOf(a, other[0])).groupId!];
    const before = (await faceOf(a, mine[1])).placedAt!;
    const anna = await card(a, 'Anna', false);
    await name(a, [mine[0]], anna);
    await run(a);
    for (const f of await facesOf(a, mine.slice(1))) {
      expect(f).toMatchObject({ state: 'open', suggestedId: anna, groupId: null });
      expect(f.similarity).toBeGreaterThan(SUGGEST_AT);
      expect(f.placedAt!.getTime()).toBeGreaterThan(before.getTime());
    }
    expect((await groupsOf(a)).map((g) => g.id)).toEqual([g2]);
    expect(g1).not.toBe(g2);
    expect((await personOf(a, anna)).facesStale).toBe(false);
    expect((await averagesOf(a)).map((p) => [p.personId, p.ownerId, p.size])).toEqual([
      [anna, null, 1],
    ]);
  });

  it('go over to a nearer person, and not to a farther one', async () => {
    const a = await newFamily().person();
    const [va, f] = [vector(1), alike(vector(1), 0.6, 2)];
    const anna = await card(a, 'Anna');
    await face(a, { vector: va, person: anna });
    const asked = await face(a, { vector: f });
    await run(a);
    const first = await faceOf(a, asked.id);
    expect(first.suggestedId).toBe(anna);

    const farther = await card(a, 'Farther');
    await face(a, { vector: alike(f, 0.5, 3), person: farther });
    await run(a);
    expect(await faceOf(a, asked.id)).toEqual(first);

    const nearer = await card(a, 'Nearer');
    await face(a, { vector: alike(f, 0.9, 4), person: nearer });
    await run(a);
    const second = await faceOf(a, asked.id);
    expect(second.suggestedId).toBe(nearer);
    expect(second.placedAt!.getTime()).toBeGreaterThan(first.placedAt!.getTime());
  });

  it('go when the names they rest on are taken off', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { vector: vector(1), person: anna });
    const asked = await face(a, { vector: vector(1, NOISE) });
    await run(a);
    expect((await faceOf(a, asked.id)).suggestedId).toBe(anna);
    await inFamily(a, async (trx) => {
      await trx
        .updateTable('face')
        .set({ state: 'deleted', personId: null })
        .where('id', '=', named.id)
        .execute();
      await trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute();
    });
    await run(a);
    expect(await faceOf(a, asked.id)).toMatchObject({
      suggestedId: null,
      groupId: expect.any(String),
      placedAt: expect.any(Date),
    });
    expect(await averagesOf(a)).toEqual([]);
  });
});

describe('private never tells the family', () => {
  it('a person named on a private photo only', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const anna = await card(a, 'Anna');
    await face(a, { vector: vector(1), person: anna, visibility: 'private' });
    const shared = await face(b, { vector: vector(1, NOISE) });
    const mine = await face(a, { vector: vector(1, NOISE), visibility: 'private' });
    const theirs = await face(b, { vector: vector(1, NOISE), visibility: 'private' });
    await run(a);
    expect((await averagesOf(a)).map((p) => p.ownerId)).toEqual([a.ctx.userId]);
    expect((await faceOf(a, mine.id)).suggestedId).toBe(anna);
    expect((await faceOf(a, shared.id)).suggestedId).toBeNull();
    expect((await faceOf(a, theirs.id)).suggestedId).toBeNull();
  });

  it('a private face joins a family group and leaves its average alone', async () => {
    const family = newFamily();
    const a = await family.person();
    await faces(await family.person(), 2, 1);
    await run(a);
    const [before] = await groupsOf(a);
    const [mine] = await faces(a, 1, 1, { visibility: 'private' });
    await run(a);
    expect((await faceOf(a, mine)).groupId).toBe(before.id);
    expect(await groupsOf(a)).toEqual([before]);
    // Nor when the average is made again.
    await inFamily(a, (trx) => trx.updateTable('faceGroup').set({ stale: true }).execute());
    await run(a);
    const [again] = await groupsOf(a);
    expect([again.size, again.stale]).toEqual([2, false]);
    expect(similarity(vectorOf(again.vector), vectorOf(before.vector))).toBeGreaterThan(0.99);
    expect((await faceOf(a, mine)).groupId).toBe(before.id);
  });

  it('a family group left with private faces only goes, and they wait again', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const shared = await face(b, { vector: vector(1, NOISE) });
    await run(a);
    const { groupId } = await faceOf(b, shared.id);
    const [mine] = await faces(a, 1, 1, { visibility: 'private' });
    await run(a);
    expect((await faceOf(a, mine)).groupId).toBe(groupId);
    await show(b, [shared.assetId], 'private');
    await run(a);
    const groups = await groupsOf(a);
    expect(groups.map((g) => g.ownerId).sort()).toEqual([a.ctx.userId, b.ctx.userId].sort());
    expect(groups.map((g) => g.id)).not.toContain(groupId);
    const mineNow = (await faceOf(a, mine)).groupId;
    expect(groups.find((g) => g.id === mineNow)?.ownerId).toBe(a.ctx.userId);
  });

  it('two owners’ private faces never meet', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const [mine] = await faces(a, 1, 1, { visibility: 'private' });
    const [theirs] = await faces(b, 1, 1, { visibility: 'private' });
    await run(a);
    const [one, two] = await facesOf(a, [mine, theirs]);
    expect(one.groupId).not.toBe(two.groupId);
    const owners = new Map((await groupsOf(a)).map((g) => [g.id, g.ownerId]));
    expect(owners.get(one.groupId!)).toBe(a.ctx.userId);
    expect(owners.get(two.groupId!)).toBe(b.ctx.userId);
  });

  it('shown to the family its name is suggested there; made private again, it no longer is', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { vector: vector(1), person: anna, visibility: 'private' });
    const shared = await face(b, { vector: vector(1, NOISE) });
    const mine = await face(a, { vector: vector(1, NOISE), visibility: 'private' });
    await run(a);
    expect((await faceOf(b, shared.id)).suggestedId).toBeNull();

    await show(a, [named.assetId], 'family');
    expect((await personOf(a, anna)).facesStale).toBe(true);
    expect(await sent(a)).toBe(1);
    await run(a);
    expect((await faceOf(b, shared.id)).suggestedId).toBe(anna);
    expect((await averagesOf(a)).map((p) => p.ownerId)).toEqual([null]);

    await show(a, [named.assetId], 'private');
    await run(a);
    expect(await faceOf(b, shared.id)).toMatchObject({
      suggestedId: null,
      groupId: expect.any(String),
    });
    expect((await faceOf(a, mine.id)).suggestedId).toBe(anna);
  });

  it('a face made private leaves the group the family sees', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const hidden = await face(a, { vector: vector(1, NOISE) });
    const [stays] = await faces(b, 1, 1);
    await run(a);
    const { groupId } = await faceOf(b, stays);
    expect((await faceOf(a, hidden.id)).groupId).toBe(groupId);
    await show(a, [hidden.assetId], 'private');
    expect(await faceOf(a, hidden.id)).toMatchObject({ groupId: null, placedAt: null });
    await run(a);
    const [group] = await groupsOf(a);
    const left = await inFamily(b, (trx) =>
      trx
        .selectFrom('blobFace')
        .innerJoin('face', 'face.blobFaceId', 'blobFace.id')
        .select('blobFace.vector')
        .where('face.id', '=', stays)
        .executeTakeFirstOrThrow(),
    );
    expect([group.id, group.size, group.ownerId]).toEqual([groupId, 1, null]);
    expect(similarity(vectorOf(group.vector), vectorOf(left.vector))).toBeCloseTo(1, 4);
  });

  it('a photo hidden while its face is compared never tells: the hiding waits for the run', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    for (let i = 0; i < 5; i++) {
      const hidden = await face(a, { vector: vector(20 + i, NOISE) });
      const other = await face(b, { vector: vector(20 + i, NOISE) });
      await Promise.all([run(a), show(a, [hidden.assetId], 'private')]);
      await run(a);
      const rows = await facesOf(a, [hidden.id, other.id]);
      const groups = new Map((await groupsOf(a)).map((g) => [g.id, g]));
      expect(groups.get(rows[1].groupId!)).toMatchObject({ ownerId: null, size: 1 });
      expect(rows[0].placedAt).not.toBeNull();
    }
  });

  it('a private photo with no owner left belongs to nobody, not to the family', async () => {
    const a = await newFamily().person();
    const orphan = await face(a, { visibility: 'private' });
    await inFamily(a, (trx) =>
      trx.updateTable('asset').set({ ownerId: null }).where('id', '=', orphan.assetId).execute(),
    );
    await run(a);
    expect((await faceOf(a, orphan.id)).placedAt).toBeNull();
    expect(await groupsOf(a)).toEqual([]);
  });
});

describe('photos nobody is shown', () => {
  it('in the trash or a document: the faces wait until they are back', async () => {
    const a = await newFamily().person();
    const trashed = await face(a, { vector: vector(1) });
    const document = await face(a, { vector: vector(2) });
    await a.post('/assets/delete', { ids: [trashed.assetId] }).expect(200);
    await a.post('/assets/kind', { ids: [document.assetId], kind: 'document' }).expect(200);
    await run(a);
    for (const f of await facesOf(a, [trashed.id, document.id])) expect(f.placedAt).toBeNull();
    expect(await sent(a)).toBe(0);
    await a.post('/assets/restore', { ids: [trashed.assetId] }).expect(200);
    await a.post('/assets/kind', { ids: [document.assetId], kind: 'photo' }).expect(200);
    expect(await sent(a)).toBe(2);
    await run(a);
    for (const f of await facesOf(a, [trashed.id, document.id])) {
      expect(f.groupId).not.toBeNull();
    }
  });

  it('a name on a photo in the trash suggests nobody once the averages are made again', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { vector: vector(1), person: anna, deleted: true });
    const asked = await face(a, { vector: vector(1, NOISE) });
    await run(a);
    expect((await faceOf(a, asked.id)).suggestedId).toBeNull();
    await a.post('/assets/restore', { ids: [named.assetId] }).expect(200);
    await run(a);
    expect((await faceOf(a, asked.id)).suggestedId).toBe(anna);
  });

  it('erased for good: what was made of its faces is made again without them', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { vector: vector(1), person: anna });
    const [stays] = await faces(a, 1, 2);
    const grouped = await face(a, { vector: vector(2, NOISE) });
    await run(a);
    expect((await groupsOf(a)).map((g) => g.size)).toEqual([2]);
    await inFamily(a, async (trx) => {
      const ids = [named.assetId, grouped.assetId];
      await trx
        .updateTable('asset')
        .set({ deletedAt: new Date() })
        .where('id', 'in', ids)
        .execute();
      await purgeAssets(trx, a.ctx.familyId, null, ids, app.get(JobsService));
    });
    expect(await sent(a)).toBe(1);
    await run(a);
    expect((await groupsOf(a)).map((g) => [g.size, g.stale])).toEqual([[1, false]]);
    expect((await faceOf(a, stays)).groupId).not.toBeNull();
    expect(await averagesOf(a)).toEqual([]);
  });
});

describe('a member who comes back', () => {
  /** B's private photos before they leave, and what A does with the name meanwhile. */
  async function away() {
    const family = newFamily();
    const a = await family.person('owner');
    const b = await family.person();
    const [anna, vera] = [await card(a, 'Anna'), await card(a, 'Vera')];
    const named = await face(a, { vector: vector(1), person: anna });
    const mine = await face(b, { vector: vector(1, NOISE), visibility: 'private' });
    await face(b, { vector: vector(2), person: vera, visibility: 'private' });
    const alikeVera = await face(b, { vector: vector(2, NOISE), visibility: 'private' });
    const unseen = await seed(b, { visibility: 'private' });
    await run(a);
    expect((await faceOf(a, mine.id)).suggestedId).toBe(anna);
    expect((await faceOf(a, alikeVera.id)).suggestedId).toBe(vera);

    await b.post('/family/leave').expect(200);
    await show(a, [named.assetId], 'private');
    // Vera's averages are made again while what B named is in the trash.
    await inFamily(a, (trx) =>
      trx.updateTable('person').set({ facesStale: true }).where('id', '=', vera).execute(),
    );
    await run(a);
    expect((await averagesOf(a)).map((p) => p.ownerId)).toEqual([a.ctx.userId]);
    return { a, b, vera, mine, alikeVera, unseen };
  }

  async function expectBack({
    a,
    b,
    vera,
    mine,
    alikeVera,
    unseen,
  }: Awaited<ReturnType<typeof away>>) {
    // At once, before any job: nothing B sees rests on a photo they do not see.
    expect(await faceOf(b, mine.id)).toMatchObject({ suggestedId: null, placedAt: null });
    await run(a);
    expect(await faceOf(b, mine.id)).toMatchObject({
      suggestedId: null,
      groupId: expect.any(String),
    });
    expect((await averagesOf(a)).map((p) => [p.personId, p.ownerId])).toContainEqual([
      vera,
      b.ctx.userId,
    ]);
    expect((await faceOf(b, alikeVera.id)).suggestedId).toBe(vera);
    const blob = await inFamily(b, (trx) =>
      trx
        .selectFrom('blob')
        .select('facesStatus')
        .where('id', '=', unseen.blobId)
        .executeTakeFirstOrThrow(),
    );
    expect(blob.facesStatus).toBe('pending');
  }

  it('by an invitation: their faces are compared again, their names count again', async () => {
    const left = await away();
    const { a, b } = left;
    const { id: invitationId } = await createInvitation(db, {
      familyId: a.ctx.familyId,
      inviterId: a.ctx.userId,
      email: b.name,
    });
    const session = await (await auth.$context).internalAdapter.createSession(b.ctx.userId);
    await request(app.getHttpServer())
      .post('/api/auth/organization/accept-invitation')
      .set('Authorization', `Bearer ${session.token}`)
      .set('x-forwarded-for', clientIp())
      .send({ invitationId })
      .expect(200);
    await expectBack(left);
  });

  it('by the nightly purge, when the invitation could not restore them', async () => {
    const left = await away();
    await addMember(db, left.a.ctx.familyId, left.b.ctx.userId, 'member');
    await app.get(PurgeExpired).run();
    await expectBack(left);
  });
});

describe('another model', () => {
  it('its groups and averages go, and named faces make new ones', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna', false);
    await face(a, { vector: vector(1), person: anna });
    const row = { familyId: a.ctx.familyId, vector: vectorBytes(vector(9)), size: 1 };
    const former = await inFamily(a, async (trx) => {
      await trx
        .insertInto('facePrototype')
        .values({ ...row, personId: anna, model: 'former' })
        .execute();
      return trx
        .insertInto('faceGroup')
        .values({ ...row, model: 'former' })
        .returning('id')
        .executeTakeFirstOrThrow();
    });
    const grouped = await face(a, { vector: vector(2), group: former.id });
    const asked = await face(a, { vector: vector(1, NOISE) });
    await run(a);
    expect((await averagesOf(a)).map((p) => [p.personId, p.model])).toEqual([[anna, 'buffalo_l']]);
    const groups = await groupsOf(a);
    expect(groups.map((g) => g.model)).toEqual(['buffalo_l']);
    expect(groups[0].id).not.toBe(former.id);
    expect((await faceOf(a, grouped.id)).groupId).toBe(groups[0].id);
    expect((await faceOf(a, asked.id)).suggestedId).toBe(anna);
  });

  it('faces it found wait until the photo is looked at again', async () => {
    const a = await newFamily().person();
    const old = await face(a);
    await inFamily(a, (trx) => trx.updateTable('blobFace').set({ model: 'former' }).execute());
    await run(a);
    expect((await faceOf(a, old.id)).placedAt).toBeNull();
    expect(await sent(a)).toBe(0);
  });
});

describe('never waits for a row somebody holds', () => {
  const lockFace = (id: string) => (trx: Transaction<DB>) =>
    trx.selectFrom('face').select('id').where('id', '=', id).forUpdate().execute();

  it('a face: the others are placed, that one is left to whoever holds it', async () => {
    const a = await newFamily().person();
    const [held, free] = await faces(a, 2, 1);
    await whileLocked(a, lockFace(held), async () => {
      await run(a);
      expect((await faceOf(a, free)).groupId).not.toBeNull();
    });
    expect((await faceOf(a, held)).placedAt).toBeNull();
    expect(await sent(a)).toBe(0);
    await run(a);
    const [one, two] = await facesOf(a, [held, free]);
    expect(one.groupId).toBe(two.groupId);
  });

  it('a face in a group that has to go: the group stays, stale, until it is let go', async () => {
    const family = newFamily();
    const a = await family.person();
    const shared = await face(a, { vector: vector(1, NOISE) });
    await run(a);
    const [mine] = await faces(await family.person(), 1, 1, { visibility: 'private' });
    await run(a);
    const { groupId } = await faceOf(a, mine);
    await name(a, [shared.id], await card(a, 'Someone else'));
    await refuse(a, mine, (await faceOf(a, shared.id)).personId!);
    await whileLocked(a, lockFace(mine), async () => {
      await run(a);
      expect(await groupsOf(a)).toEqual([expect.objectContaining({ id: groupId, stale: true })]);
      expect((await faceOf(a, mine)).groupId).toBe(groupId);
    });
    await run(a);
    expect((await groupsOf(a)).map((g) => g.id)).not.toContain(groupId);
    expect((await faceOf(a, mine)).groupId).not.toBeNull();
  });

  it('a group being marked stale: a face like it waits, and makes no second group', async () => {
    const a = await newFamily().person();
    await faces(a, 1, 1);
    await run(a);
    const [group] = await groupsOf(a);
    const [later] = await faces(a, 1, 1);
    await whileLocked(
      a,
      (trx) =>
        trx.updateTable('faceGroup').set({ stale: true }).where('id', '=', group.id).execute(),
      async () => {
        await run(a);
        expect((await faceOf(a, later)).placedAt).toBeNull();
      },
    );
    await run(a);
    expect((await groupsOf(a)).map((g) => [g.id, g.size, g.stale])).toEqual([[group.id, 2, false]]);
  });

  it('a person being marked stale: a face like them waits for their new averages', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    await face(a, { vector: vector(1), person: anna });
    await run(a);
    const [later] = await faces(a, 1, 1);
    await whileLocked(
      a,
      (trx) => trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute(),
      async () => {
        await run(a);
        expect((await faceOf(a, later)).placedAt).toBeNull();
      },
    );
    await run(a);
    expect((await faceOf(a, later)).suggestedId).toBe(anna);
  });

  it('a card being edited: the run asks for another, since the editor will not', async () => {
    const a = await newFamily().person();
    const anna = await card(a, 'Anna');
    await face(a, { vector: vector(1), person: anna });
    await run(a);
    const [asked] = await faces(a, 1, 1);
    const edit = (trx: Transaction<DB>) =>
      trx.selectFrom('person').select('id').where('id', '=', anna).forUpdate().execute();
    await whileLocked(a, edit, async () => {
      await run(a);
      expect((await faceOf(a, asked)).placedAt).toBeNull();
    });
    expect(await sent(a)).toBe(1);
    await run(a);
    expect((await faceOf(a, asked)).suggestedId).toBe(anna);

    // The same for a person whose averages are to be made again.
    await inFamily(a, (trx) => trx.updateTable('person').set({ facesStale: true }).execute());
    await whileLocked(a, edit, () => run(a));
    expect((await personOf(a, anna)).facesStale).toBe(true);
    expect(await sent(a)).toBe(1);
    await run(a);
    expect((await personOf(a, anna)).facesStale).toBe(false);
  });

  /** When the family's jobs start, in seconds from when they were sent. */
  const delays = async (who: Person) =>
    (
      await sql<{ delay: number }>`select extract(epoch from start_after - created_on)::int as delay
        from pgboss.job where name = ${GROUP_FACES} and data->>'familyId' = ${who.ctx.familyId}
        order by created_on`.execute(db)
    ).rows.map((r) => r.delay);

  it('a suggested face: what it rested on is gone, and it goes too once it is let go', async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const anna = await card(a, 'Anna');
    const named = await face(a, { vector: vector(1), person: anna });
    const shared = await face(b, { vector: vector(1, NOISE) });
    await run(a);
    expect((await faceOf(b, shared.id)).suggestedId).toBe(anna);
    await show(a, [named.assetId], 'private');
    const [other] = await faces(b, 1, 2);
    await whileLocked(a, lockFace(shared.id), async () => {
      await run(a);
      // The others do not wait for it.
      expect((await faceOf(b, other)).groupId).not.toBeNull();
    });
    // Still to be compared with everybody placed.
    expect((await personOf(a, anna)).facesCompare).not.toBeNull();
    // Later, not over and over while the face is held.
    const [again, ...more] = await delays(a);
    expect(more).toEqual([]);
    expect(again).toBeGreaterThanOrEqual(5);
    // The holder changed nothing and asked for nothing.
    await run(a);
    expect(await faceOf(b, shared.id)).toMatchObject({
      suggestedId: null,
      groupId: expect.any(String),
    });
    expect((await personOf(a, anna)).facesCompare).toBeNull();
    expect(await delays(a)).toEqual([]);
  });

  it('a face in a group that is a named person’s: it moves to them once it is let go', async () => {
    const a = await newFamily().person();
    const [first, held, free] = await faces(a, 3, 1);
    await run(a);
    const anna = await card(a, 'Anna', false);
    await name(a, [first], anna);
    await whileLocked(a, lockFace(held), async () => {
      await run(a);
      expect((await faceOf(a, free)).suggestedId).toBe(anna);
      expect((await faceOf(a, held)).groupId).not.toBeNull();
    });
    expect((await personOf(a, anna)).facesCompare).not.toBeNull();
    await run(a);
    expect(await faceOf(a, held)).toMatchObject({ suggestedId: anna, groupId: null });
    expect(await groupsOf(a)).toEqual([]);
  });

  it('a group whose faces are a named person’s: they move once it is let go', async () => {
    const a = await newFamily().person();
    const two = await faces(a, 2, 1);
    await run(a);
    const [group] = await groupsOf(a);
    const anna = await card(a, 'Anna');
    await face(a, { vector: vector(1), person: anna });
    await whileLocked(
      a,
      (trx) =>
        trx.selectFrom('faceGroup').select('id').where('id', '=', group.id).forUpdate().execute(),
      () => run(a),
    );
    await run(a);
    for (const f of await facesOf(a, two)) {
      expect(f).toMatchObject({ suggestedId: anna, groupId: null });
    }
    expect(await groupsOf(a)).toEqual([]);
  });
});
