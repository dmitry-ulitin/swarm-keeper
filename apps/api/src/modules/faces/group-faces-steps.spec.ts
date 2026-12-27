import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsService } from '../jobs/index.js';
import { similarity } from './engine/face-engine.js';
import { GroupFaces, needsGrouping } from './group-faces.js';
import { FakeEngine, faceKit } from './testing.js';
import { vectorBytes } from './vectors.js';

/** Happens each time a run lets others have their turn while it compares. */
const breath = vi.hoisted(() => ({ on: undefined as undefined | (() => Promise<void>) }));
vi.mock('node:timers/promises', async (original) => {
  const real = await original<typeof import('node:timers/promises')>();
  const setImmediate = async () => {
    await breath.on?.();
    await real.setImmediate();
  };
  return { ...real, setImmediate, default: { ...real, setImmediate } };
});

// A grouping run is several transactions, so that nobody waits for its comparing. What may come in
// between, or end it there.
describe('GroupFaces, step by step', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const kit = faceKit(() => ({ app, db, auth }));
  const { newFamily, seed, lone, vector, stateOf, refusedFor, inFamily } = kit;

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startFacesApp({ engine: new FakeEngine() }));
  });
  afterAll(() => app.close());
  afterEach(() => {
    breath.on = undefined;
  });

  /** Alike `like` by `by`, and nobody else. */
  function alike(like: Float32Array, by: number, seedOf: number): Float32Array {
    const other = vector(seedOf);
    const along = similarity(like, other);
    const apart = other.map((v, i) => v - along * like[i]);
    const length = Math.hypot(...apart);
    return like.map((v, i) => by * v + (Math.sqrt(1 - by * by) * apart[i]) / length);
  }

  /** The job, with something happening after each of its transactions: the first is number 1. */
  function run(who: Person, after?: (step: number) => Promise<void>): Promise<void> {
    const real = app.get(FamilyDb);
    let step = 0;
    const stepped = {
      run: async (ctx: Person['ctx'], fn: (trx: Transaction<DB>) => Promise<unknown>) => {
        const result = await real.run(ctx, fn);
        step += 1;
        await after?.(step);
        return result;
      },
    } as FamilyDb;
    return new GroupFaces(stepped, app.get(JobsService)).run({ familyId: who.ctx.familyId });
  }
  const inFuture = () => new Date(Date.now() + 60_000).toISOString();
  const waits = (who: Person) => inFamily(who, needsGrouping);
  /** Runs until there is nothing more to do. */
  async function settle(who: Person) {
    for (let runs = 0; await waits(who); runs++) {
      expect(runs, 'runs without an end').toBeLessThan(5);
      await run(who);
    }
  }
  const name = (who: Person, groupId: string, name: string) =>
    who.post('/faces/name', { group: `g:${groupId}`, asOf: inFuture(), name });

  const WHO = vector(1);
  /**
   * Anna, just named by a group of hers (the job is due): another group of hers, in which the
   * family's face and a private one are, a stranger's group, and a face that waits.
   */
  async function world() {
    const family = newFamily();
    const a = await family.person('owner');
    const b = await family.person();
    const of = (v: Float32Array, seedOf: number, visibility?: 'private') =>
      lone(a, { vector: alike(v, 0.97, seedOf) }, { visibility });
    const first = [await of(WHO, 11), await of(WHO, 12)];
    // Hers as well, but not alike enough to have come into one group.
    const later = alike(WHO, 0.48, 2);
    const second = [await of(later, 13), await of(later, 14), await of(later, 15, 'private')];
    const stranger = [await of(vector(3), 16), await of(vector(3), 17)];
    await run(a);
    const groupOf = async (f: { id: string }) => (await stateOf(a, f.id))!.groupId!;
    const [g1, g2, g3] = [
      await groupOf(first[0]),
      await groupOf(second[0]),
      await groupOf(stranger[0]),
    ];
    expect(new Set([g1, g2, g3]).size).toBe(3);
    expect(await groupOf(second[2])).toBe(g2);
    const waiting = await of(WHO, 18);
    const { person } = (await name(a, g1, 'Anna').expect(200)).body as { person: { id: string } };
    return { a, b, anna: person.id, first, second, stranger, waiting, g2, g3 };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** What is alike Anna is suggested to be her; the stranger's stay together. */
  async function expectDone({ a, anna, second, stranger, waiting, g3 }: World) {
    for (const { id } of [...second, waiting]) {
      expect(await stateOf(a, id)).toMatchObject({
        ...{ state: 'open', suggestedId: anna, groupId: null },
      });
    }
    for (const { id } of stranger) expect((await stateOf(a, id))!.groupId).toBe(g3);
    expect((await groups(a)).map((g) => [g.id, g.size, g.stale])).toEqual([[g3, 2, false]]);
    expect(await waits(a)).toBe(false);
  }
  const groups = (who: Person) =>
    inFamily(who, (trx) => trx.selectFrom('faceGroup').selectAll().orderBy('id').execute());

  /** Calls `at` with every step a run has, each time in another family. */
  async function atEveryStep(at: (w: World, step: number) => Promise<'ran' | 'over'>) {
    let steps = 0;
    while ((await at(await world(), steps + 1)) === 'ran') steps += 1;
    return steps;
  }
  /** `act` after one transaction of a run; then whatever is due. */
  const between = (act: (w: World) => Promise<unknown>, check: (w: World) => Promise<void>) =>
    atEveryStep(async (w, at) => {
      let acted = false;
      await run(w.a, async (step) => {
        if (step !== at) return;
        acted = true;
        await act(w);
      });
      if (!acted) return 'over';
      await settle(w.a);
      await check(w);
      return 'ran';
    });

  it('does all of it in one run', async () => {
    const w = await world();
    await run(w.a);
    await expectDone(w);
  });

  it('nobody waits for its comparing: another group gets the same name meanwhile', async () => {
    for (let at = 1; ; at++) {
      const w = await world();
      let breaths = 0;
      let answered: number | undefined;
      breath.on = async () => {
        breaths += 1;
        if (breaths !== at) return;
        breath.on = undefined;
        // By their ids: once compared, they are suggested and no longer in the group.
        const answer = w.a
          .post('/faces/name', { faceIds: w.second.map((f) => f.id), name: 'anna' })
          .then((r) => r.status);
        answered = await Promise.race([
          answer,
          new Promise<undefined>((resolve) => setTimeout(resolve, 2000, undefined)),
        ]);
      };
      await run(w.a);
      breath.on = undefined;
      if (breaths < at) break;
      expect(answered, `at breath ${at}`).toBe(200);
      await settle(w.a);
      for (const { id } of w.second) {
        expect(await stateOf(w.a, id)).toMatchObject({ state: 'named', personId: w.anna });
      }
    }
  }, 60_000);

  it('killed after any of its transactions, the next one finishes', async () => {
    const steps = await atEveryStep(async (w, at) => {
      const killed = await run(w.a, async (step) => {
        if (step === at) throw new Error('killed');
      }).then(
        () => false,
        () => true,
      );
      if (!killed) return 'over';
      await settle(w.a);
      await expectDone(w);
      return 'ran';
    });
    // Reading, averages, comparing and the rest are apart.
    expect(steps).toBeGreaterThan(4);
  }, 60_000);

  it('two runs at once, and one more behind a killed one, end in the right state', async () => {
    const w = await world();
    await Promise.all([run(w.a), run(w.a)]);
    await settle(w.a);
    await expectDone(w);

    const other = await world();
    const killed = run(other.a, async (step) => {
      if (step === 4) throw new Error('killed');
    });
    await Promise.allSettled([killed, run(other.a)]);
    await settle(other.a);
    await expectDone(other);
  });

  it('a second name in between stays, and she is compared by both', async () => {
    await between(
      async ({ a, g2, second }) => {
        const { status } = await name(a, g2, 'Anna');
        // Once compared, they are suggested and no longer in the group.
        if (status === 409) {
          const faceIds = second.map((f) => f.id);
          await a.post('/faces/name', { faceIds, name: 'Anna' }).expect(200);
        } else {
          expect(status).toBe(200);
        }
      },
      async ({ a, anna, second, waiting }) => {
        for (const { id } of second) {
          expect(await stateOf(a, id)).toMatchObject({ state: 'named', personId: anna });
        }
        expect((await stateOf(a, waiting.id))!.suggestedId).toBe(anna);
        const averages = await inFamily(a, (trx) =>
          trx.selectFrom('facePrototype').select(['ownerId', 'size']).execute(),
        );
        // The private one is in the owner's layer, and nowhere else.
        expect(averages.filter((p) => p.ownerId === null).reduce((n, p) => n + p.size, 0)).toBe(4);
        expect(averages.filter((p) => p.ownerId !== null)).toEqual([
          { ownerId: a.ctx.userId, size: 1 },
        ]);
      },
    );
  }, 60_000);

  it('averages made again meanwhile, by a run that is killed then, are compared with too', async () => {
    await between(
      async ({ a, anna, stranger }) => {
        // She looks like the stranger too, it turns out.
        await a.post('/faces/name', { faceIds: [stranger[0].id], personId: anna }).expect(200);
        const made = async () => {
          const { facesStale, facesCompare } = await inFamily(a, (trx) =>
            trx
              .selectFrom('person')
              .select(['facesStale', 'facesCompare'])
              .where('id', '=', anna)
              .executeTakeFirstOrThrow(),
          );
          return !facesStale && facesCompare !== null;
        };
        await expect(
          run(a, async () => {
            if (await made()) throw new Error('killed');
          }),
        ).rejects.toThrow('killed');
      },
      async ({ a, anna, second, stranger, waiting }) => {
        for (const { id } of [stranger[1], ...second, waiting]) {
          expect((await stateOf(a, id))!.suggestedId).toBe(anna);
        }
      },
    );
  }, 60_000);

  it('a No in between holds: that face is never suggested to be her again', async () => {
    await between(
      ({ a, anna, waiting }) =>
        // Named and refused is a No whether it was suggested yet or not.
        a
          .post('/faces/name', { faceIds: [waiting.id], personId: anna })
          .expect(200)
          .then(() =>
            a.post('/faces/refuse', { faceIds: [waiting.id], personId: anna }).expect(200),
          ),
      async ({ a, anna, second, waiting }) => {
        expect(await refusedFor(a, waiting.id)).toEqual([anna]);
        expect(await stateOf(a, waiting.id)).toMatchObject({
          ...{ state: 'open', suggestedId: null, groupId: expect.any(String) },
        });
        expect((await stateOf(a, second[0].id))!.suggestedId).toBe(anna);
      },
    );
  }, 60_000);

  it('a No while it compares holds: the group it made is not left behind empty', async () => {
    const a = await newFamily().person('owner');
    const face = vector(6);
    const vera = await kit.seedPerson(a, 'Vera');
    await lone(a, { vector: alike(face, 0.6, 7), person: vera });
    const asked = await lone(a, { vector: face, suggested: vera });
    const anna = await kit.seedPerson(a, 'Anna');
    await lone(a, { vector: alike(face, 0.9, 8), person: anna });
    await inFamily(a, (trx) =>
      trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute(),
    );
    breath.on = async () => {
      breath.on = undefined;
      await a
        .post('/faces/refuse', { group: `p:${vera}`, asOf: inFuture(), personId: vera })
        .expect(200);
    };
    await run(a);
    // In the group the answer named, for whoever says next who it is.
    const { groupId, suggestedId } = (await stateOf(a, asked.id))!;
    expect(suggestedId).toBeNull();
    expect((await groups(a)).map((g) => g.id)).toEqual([groupId]);
    await settle(a);
    expect((await stateOf(a, asked.id))!.suggestedId).toBe(anna);
    expect(await groups(a)).toEqual([]);
  });

  it('photos made private in between tell the family nothing', async () => {
    await between(
      ({ a, first }) =>
        a
          .post('/assets/visibility', { ids: first.map((f) => f.assetId), visibility: 'private' })
          .expect(200),
      async ({ a, anna, second, waiting }) => {
        const averages = await inFamily(a, (trx) =>
          trx.selectFrom('facePrototype').select('ownerId').execute(),
        );
        expect(new Set(averages.map((p) => p.ownerId))).toEqual(new Set([a.ctx.userId]));
        for (const { id } of [second[0], second[1], waiting]) {
          expect(await stateOf(a, id)).toMatchObject({
            ...{ suggestedId: null, groupId: expect.any(String) },
          });
        }
        expect((await stateOf(a, second[2].id))!.suggestedId).toBe(anna);
      },
    );
  }, 60_000);

  it('her card deleted in between is gone, and her faces are nobody’s', async () => {
    await between(
      ({ a, anna }) => a.del(`/people/${anna}`).expect(204),
      async ({ a, first, second, waiting, stranger, g3 }) => {
        for (const { id } of [...first, ...second, waiting]) {
          expect(await stateOf(a, id)).toMatchObject({
            ...{ state: 'open', personId: null, suggestedId: null, groupId: expect.any(String) },
          });
        }
        for (const { id } of stranger) expect((await stateOf(a, id))!.groupId).toBe(g3);
      },
    );
  }, 60_000);

  describe('with more faces than it compares at once', () => {
    /** The first of the archive's faces and its last are alike Anna; 2,000 of nobody between. */
    async function many() {
      const a = await newFamily().person('owner');
      const later = alike(WHO, 0.9, 2);
      const early = await lone(a, { vector: later });
      await run(a);
      const photo = await seed(a);
      await inFamily(a, async (trx) => {
        const { id: groupId } = await trx
          .insertInto('faceGroup')
          .values({
            ...{ familyId: a.ctx.familyId, size: 2000, model: 'buffalo_l' },
            vector: vectorBytes(vector(5)),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await sql`with found as (
            insert into blob_face (family_id, blob_id, x, y, w, h, score, vector, model, picture_key)
            select ${a.ctx.familyId}::uuid, ${photo.blobId}::uuid, 0.1, 0.1, 0.1, 0.1, 0.9,
              ${vectorBytes(vector(5))}::bytea, 'buffalo_l', 'k' from generate_series(1, 2000)
            returning id)
          insert into face (family_id, asset_id, blob_face_id, x, y, w, h, source, group_id,
            similarity, placed_at)
          select ${a.ctx.familyId}::uuid, ${photo.id}::uuid, id, 0.1, 0.1, 0.1, 0.1, 'found',
            ${groupId}::uuid, 1, now() from found`.execute(trx);
      });
      const late = await lone(a, { vector: alike(later, 0.97, 21) });
      await run(a);
      expect((await stateOf(a, late.id))!.groupId).toBe((await stateOf(a, early.id))!.groupId);
      const anna = await kit.seedPerson(a, 'Anna');
      const named = await lone(a, { vector: WHO, person: anna });
      await inFamily(a, (trx) =>
        trx.updateTable('person').set({ facesStale: true }).where('id', '=', anna).execute(),
      );
      return { a, anna, early, late, named };
    }
    type Many = Awaited<ReturnType<typeof many>>;
    /** `act` once, when the first face is compared with her and the last is not. */
    const midway = async ({ a, anna, early, late }: Many, act: () => Promise<void>) => {
      let acted = false;
      await run(a, async () => {
        if (acted || (await stateOf(a, early.id))!.suggestedId !== anna) return;
        expect((await stateOf(a, late.id))!.suggestedId).toBeNull();
        acted = true;
        await act();
      });
      expect(acted).toBe(true);
    };

    it('a Yes covers only what the list showed, in the middle of the comparing too', async () => {
      const m = await many();
      const { a, anna, early, late } = m;
      let asOf = '';
      await midway(m, async () => {
        const list = (await a.get('/faces/groups').expect(200)).body as {
          asOf: string;
          groups: { key: string; count: number }[];
        };
        expect(list.groups).toContainEqual(expect.objectContaining({ key: `p:${anna}`, count: 1 }));
        asOf = list.asOf;
      });
      expect((await stateOf(a, late.id))!.suggestedId).toBe(anna);
      const { body } = await a
        .post('/faces/name', { group: `p:${anna}`, asOf, personId: anna })
        .expect(200);
      expect((body as { count: number }).count).toBe(1);
      expect((await stateOf(a, early.id))!.state).toBe('named');
      expect((await stateOf(a, late.id))!.state).toBe('open');
    });

    it.each([
      ['between two parts', false],
      ['while a part is compared', true],
    ])('averages stale since, %s, are not placed by', async (_when, inside) => {
      const m = await many();
      const { a, early, late, named } = m;
      await midway(m, async () => {
        const hide = async () => {
          breath.on = undefined;
          await a
            .post('/assets/visibility', { ids: [named.assetId], visibility: 'private' })
            .expect(200);
        };
        if (inside) breath.on = hide;
        else await hide();
      });
      // What she was known by is private now: nobody of the family's faces rests on it any more.
      expect((await stateOf(a, late.id))!.suggestedId).toBeNull();
      await settle(a);
      for (const f of [early, late]) expect((await stateOf(a, f.id))!.suggestedId).toBeNull();
    });
  });
});
