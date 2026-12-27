import { setImmediate } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import {
  FACE_MODEL,
  GROUP_FACES,
  type GroupFacesJob,
  anyOf,
  requestGrouping,
} from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { type Average, Averages, GROUP_AT, SUGGEST_AT, average, clusters } from './grouping.js';
import { vectorBytes, vectorOf } from './vectors.js';

/** Waiting faces placed by one run. */
const FACES_AT_ONCE = 500;
/** People, and groups, whose averages one run makes again. */
const PEOPLE_AT_ONCE = 50;
const GROUPS_AT_ONCE = 500;
/** Groups in one transaction: whoever answers about one of them waits for it. */
const GROUPS_PER_STEP = 50;
/** Faces placed before that one transaction compares. */
const READ_AT_ONCE = 2000;
/** Seconds until a run looks again at faces somebody held: soon, but not over and over. */
const HELD_FOR = 10;
/** Faces compared before others get their turn in this process. */
const BREATH = 50;

/** One transaction of a run. */
interface Step {
  trx: Transaction<DB>;
  familyId: string;
  /**
   * The `placed_at` of every face it gives another group or suggestion: later than that of the
   * step before. Taken when no other step is under way, so what a list showed before is never as
   * late as what comes after.
   */
  now: Date;
}
type Steps = <T>(work: (step: Step) => Promise<T>) => Promise<T>;

/** A face's new place: `suggested` or `group`, the other one null. */
interface Place {
  id: string;
  suggested: string | null;
  group: string | null;
  similarity: number;
}

/** A face placed before, as `compareSome` read it. */
interface Read {
  id: string;
  groupId: string | null;
  suggestedId: string | null;
}

/** What comparing with new averages means for a face placed before. */
interface Change {
  face: Read;
  /** `null`: it waits again. */
  to: Place | null;
  /** The people it rests on: whom the face leaves or stays with, and all it is alike enough. */
  people: string[];
}

/** A person's new averages, while placed faces are compared with them. */
interface Compared {
  /** `person.faces_compare`: another one when they were made again. */
  id: string;
  averages: Averages;
}

/** What a run compares: open and named faces with a vector of this model, on shown photos. */
const comparable = (trx: Transaction<DB>) =>
  trx
    .selectFrom('face')
    .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
    .innerJoin('asset', 'asset.id', 'face.assetId')
    .where('blobFace.model', '=', FACE_MODEL)
    .where('asset.kind', '=', 'photo')
    .where('asset.deletedAt', 'is', null)
    // A private photo whose owner is gone has no layer: it must not pass for the family's.
    .where((eb) =>
      eb.or([eb('asset.visibility', '=', 'family'), eb('asset.ownerId', 'is not', null)]),
    );

/** Whose photos a face is compared with: null is the family's, otherwise its owner's as well. */
const LAYER = sql<string | null>`case when asset.visibility = 'family' then null
  else asset.owner_id end`;

const waiting = (trx: Transaction<DB>) =>
  comparable(trx).where('face.state', '=', 'open').where('face.placedAt', 'is', null);

/** Whether `face.group` has anything to do for the family of `trx`. */
export async function needsGrouping(trx: Transaction<DB>): Promise<boolean> {
  const { needed } = await trx
    .selectNoFrom((eb) =>
      eb
        .or([
          eb.exists(waiting(trx).select('face.id')),
          eb.exists(
            eb
              .selectFrom('person')
              .select('id')
              .where((or) =>
                or.or([or('facesStale', '=', true), or('facesCompare', 'is not', null)]),
              ),
          ),
          eb.exists(
            eb
              .selectFrom('faceGroup')
              .select('id')
              .where((or) => or.or([or('stale', '=', true), or('model', '!=', FACE_MODEL)])),
          ),
          eb.exists(eb.selectFrom('facePrototype').select('id').where('model', '!=', FACE_MODEL)),
        ])
        .as('needed'),
    )
    .executeTakeFirstOrThrow();
  return Boolean(needed);
}

/**
 * Puts nameless faces into groups and suggests named people (A15); it never names anybody. Runs
 * as the system actor, and does nothing when nothing waits.
 *
 * Averages are kept in layers: the family's are made of faces on family photos only, and those of
 * a private photo are its owner's alone. A face on a family photo is compared with the family's,
 * so nothing the family sees rests on a private photo.
 *
 * A run is a row of short transactions, so that whoever answers about a person or a group never
 * waits for the comparing: the averages of each stale person, the placed faces against these
 * people a part at a time, the averages of stale groups, and last the waiting faces. Each reads
 * what it needs anew, and one of a family is under way at a time. What is left to do is in the
 * rows alone, so a run stopped anywhere, or two that take turns, lose nothing:
 *
 * - `faces_stale` (a person, a group): the averages say something of faces they should not, or not
 *   of all they should. Nothing is placed by them until they are made again;
 * - `person.faces_compare`: the averages are new, and placed faces are still to be compared with
 *   them. A person marked stale meanwhile drops out: it begins anew with the next averages;
 * - `face.placed_at` null: the face waits.
 *
 * Answers, purges and changes of visibility lock faces, then groups, then people, and may do so
 * between any two transactions or during one. So once it holds a row a run never waits for one
 * somebody else holds: it skips those faces, groups and people, and it changes a face only where
 * it still is as it was read. Whoever changes faces or marks groups sends `face.group` when done;
 * those who edit a person's card do not, so for them the run asks for another itself. A placed
 * face it had to skip waits for nothing any more, whatever its holder does: the people it should
 * have been compared with keep `faces_compare`, and a later run comes back for it.
 */
@Injectable()
export class GroupFaces {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async run({ familyId }: GroupFacesJob): Promise<void> {
    let last = 0;
    const steps: Steps = (work) =>
      this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`${familyId}:face.group`}, 0))`.execute(
          trx,
        );
        // New rows refer to the family; someone holding it (hiding all they have) may go on to
        // lock faces. Waited for now, while this step holds nothing they could want.
        await trx
          .selectFrom('organization')
          .select('id')
          .where('id', '=', familyId)
          .forKeyShare()
          .execute();
        last = Math.max(Date.now(), last + 1);
        return work({ trx, familyId, now: new Date(last) });
      });

    // What they ask for is seen from here on, so this run does it. They go once it has: should it
    // fail, they are still there.
    const { asked, needed } = await steps(async (step) => {
      const { trx } = step;
      const asked = await this.jobs.waiting<GroupFacesJob>(trx, GROUP_FACES, { familyId });
      const needed = await needsGrouping(trx);
      if (needed) await dropFormerModels(step);
      else await this.jobs.drop(trx, GROUP_FACES, asked);
      return { asked, needed };
    });
    if (!needed) return;
    await averagePeople(steps);
    const missed = await comparePeople(steps);
    const moreGroups = await averageGroups(steps);
    await steps(async (step) => {
      const { trx } = step;
      const people = await peopleLeft(trx, missed);
      // Faces are compared with averages that are up to date: the rest of these come first.
      const more = moreGroups || people.stale || (await place(step));
      if (more || people.compare || missed.length > 0) {
        // Not at once when something is held: with many people it would be the same ones each time.
        await requestGrouping(trx, this.jobs, familyId, missed.length > 0 ? HELD_FOR : 0);
      }
      await this.jobs.drop(trx, GROUP_FACES, asked);
    });
  }
}

/** Averages of another model say nothing about today's vectors: they go, and all are made anew. */
async function dropFormerModels({ trx }: Step): Promise<void> {
  const dropped = await trx
    .deleteFrom('facePrototype')
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('facePrototype')
        .select('id')
        .where('model', '!=', FACE_MODEL)
        .forUpdate()
        .skipLocked(),
    )
    .returning('id')
    .execute();
  const groups = await trx
    .selectFrom('faceGroup')
    .select('id')
    .where('model', '!=', FACE_MODEL)
    .execute();
  if (dropped.length + groups.length === 0) return;
  await dismiss(
    trx,
    groups.map((g) => g.id),
  );
  // One skipped here has no names of this model yet, or they were marked when they were found.
  await trx
    .updateTable('person')
    .set({ facesStale: true })
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('person')
        .select('id')
        .where('id', 'in', (named) =>
          named
            .selectFrom('face')
            .select('personId')
            .where('state', '=', 'named')
            .where('personId', 'is not', null)
            .$narrowType<{ personId: string }>(),
        )
        .orderBy('id')
        .forNoKeyUpdate()
        .skipLocked(),
    )
    .execute();
}

/** Makes the averages of stale people again, each in a step: naming one waits for it. */
async function averagePeople(steps: Steps): Promise<void> {
  const ids = await steps(({ trx }) =>
    trx
      .selectFrom('person')
      .select('id')
      .where('facesStale', '=', true)
      .orderBy('id')
      .limit(PEOPLE_AT_ONCE)
      .execute(),
  );
  for (const { id } of ids) await steps((step) => averagePerson(step, id));
}

async function averagePerson({ trx, familyId }: Step, personId: string): Promise<void> {
  const stale = await trx
    .selectFrom('person')
    .select('id')
    .where('id', '=', personId)
    .where('facesStale', '=', true)
    .forNoKeyUpdate()
    .skipLocked()
    .executeTakeFirst();
  if (!stale) return;
  // Before their faces are read: a name given from now on waits for this step, and marks again.
  await trx
    .updateTable('person')
    .set({ facesStale: false, facesCompare: sql`uuidv7()` })
    .where('id', '=', personId)
    .execute();
  await trx.deleteFrom('facePrototype').where('personId', '=', personId).execute();
  const layers = new Map<string | null, Float32Array[]>();
  const faces = await comparable(trx)
    .select(['blobFace.vector', LAYER.as('layer')])
    .where('face.state', '=', 'named')
    .where('face.personId', '=', personId)
    .orderBy('face.id')
    .execute();
  for (const { layer, vector } of faces) {
    if (!layers.has(layer)) layers.set(layer, []);
    layers.get(layer)!.push(vectorOf(vector));
  }
  for (const [ownerId, vectors] of layers) {
    await trx
      .insertInto('facePrototype')
      .values(
        clusters(vectors).map(({ vector, size }) => ({
          ...{ familyId, personId, ownerId, size, model: FACE_MODEL },
          vector: vectorBytes(vector),
        })),
      )
      .execute();
  }
}

/**
 * Compares the faces placed before with averages that are new, those a stopped run left included.
 * Returns the people with faces that could not be changed now.
 */
async function comparePeople(steps: Steps): Promise<string[]> {
  const { people, ids } = await steps(async ({ trx }) => {
    const people = await newAverages(trx);
    if (people.size === 0) return { people, ids: [] };
    const placed = await comparable(trx)
      .select('face.id')
      .where('face.state', '=', 'open')
      .where('face.placedAt', 'is not', null)
      .orderBy('face.id')
      .execute();
    return { people, ids: placed.map((f) => f.id) };
  });
  if (people.size === 0) return [];
  const missed = new Set<string>();
  for (let from = 0; from < ids.length; from += READ_AT_ONCE) {
    const some = ids.slice(from, from + READ_AT_ONCE);
    for (const id of await steps((step) => compareSome(step, people, some))) missed.add(id);
  }
  // Those marked stale or averaged again meanwhile have another id by now, or get one.
  const done = [...people].filter(([id]) => !missed.has(id));
  await steps(({ trx }) =>
    trx
      .updateTable('person')
      .set({ facesCompare: null })
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('person')
          .select('id')
          .where('id', '=', anyOf(done.map(([id]) => id)))
          .where('facesCompare', '=', anyOf(done.map(([, { id }]) => id)))
          .orderBy('id')
          .forNoKeyUpdate()
          .skipLocked(),
      )
      .execute(),
  );
  return [...missed];
}

/** The people placed faces are still to be compared with, by averages that are not stale. */
async function newAverages(trx: Transaction<DB>): Promise<Map<string, Compared>> {
  const rows = await trx
    .selectFrom('person')
    .select(['id', 'facesCompare'])
    .where('facesCompare', 'is not', null)
    .$narrowType<{ facesCompare: string }>()
    .where('facesStale', '=', false)
    .orderBy('id')
    .limit(PEOPLE_AT_ONCE)
    .execute();
  const people = new Map(
    rows.map((p) => [p.id, { id: p.facesCompare, averages: new Averages() }] as const),
  );
  const averages = await trx
    .selectFrom('facePrototype')
    .select(['personId', 'ownerId', 'vector', 'size'])
    .where('personId', '=', anyOf([...people.keys()]))
    .orderBy('id')
    .execute();
  for (const { personId, ownerId, vector, size } of averages) {
    people.get(personId)!.averages.add(personId, ownerId, vectorOf(vector), size);
  }
  return people;
}

/** Those of `people` whose averages are still the ones being compared with, and not stale. */
const unchanged = (trx: Transaction<DB>, people: ReadonlyMap<string, Compared>) =>
  trx
    .selectFrom('person')
    .select('id')
    .where('id', '=', anyOf([...people.keys()]))
    .where('facesCompare', '=', anyOf([...people.values()].map((p) => p.id)))
    .where('facesStale', '=', false);

/**
 * Some faces placed before, against these people's new averages. A suggestion no longer alike
 * enough waits again; a face of a group, or alike another person more, is suggested the nearest of
 * these. Nothing is locked while it compares. Returns the people with faces it could not change.
 */
async function compareSome(
  step: Step,
  all: ReadonlyMap<string, Compared>,
  ids: readonly string[],
): Promise<string[]> {
  const { trx } = step;
  const same = new Set((await unchanged(trx, all).execute()).map((p) => p.id));
  const people = new Map([...all].filter(([id]) => same.has(id)));
  if (people.size === 0) return [];
  const faces = await comparable(trx)
    .select(['face.id', 'face.groupId', 'face.suggestedId', 'face.similarity'])
    .select(['blobFace.vector', LAYER.as('layer')])
    .where('face.id', '=', anyOf(ids))
    .where('face.state', '=', 'open')
    .where('face.placedAt', 'is not', null)
    .execute();
  const refused = await refusals(trx, ids);
  const changes: Change[] = [];
  for (const [i, face] of faces.entries()) {
    if (i % BREATH === 0) await setImmediate();
    const vector = vectorOf(face.vector);
    const { id, suggestedId: has } = face;
    const compared = has !== null && people.has(has);
    const alike: string[] = compared ? [has] : [];
    let similarity = has === null ? -1 : (face.similarity ?? -1);
    if (compared) {
      similarity = people.get(has)!.averages.nearest(vector, face.layer)?.similarity ?? -1;
      if (similarity < SUGGEST_AT) {
        changes.push({ face, to: null, people: alike });
        continue;
      }
    }
    let suggested = has;
    for (const [personId, { averages }] of people) {
      if (personId === has || refused.get(id)?.has(personId)) continue;
      const by = averages.nearest(vector, face.layer)?.similarity ?? -1;
      if (by < SUGGEST_AT) continue;
      alike.push(personId);
      if (by > similarity) {
        suggested = personId;
        similarity = by;
      }
    }
    if (suggested !== has || compared) {
      changes.push({ face, to: { id, suggested, group: null, similarity }, people: alike });
    }
  }
  return apply(step, people, changes);
}

/**
 * Makes these changes where the faces still are as they were read, and what they rest on still
 * holds. Returns the people of the others that are still placed somewhere: held by somebody, or
 * just moved by an answer.
 */
async function apply(
  step: Step,
  people: ReadonlyMap<string, Compared>,
  changes: readonly Change[],
): Promise<string[]> {
  if (changes.length === 0) return [];
  const { trx } = step;
  const moves = (c: Change) => c.to !== null && c.to.suggested !== c.face.suggestedId;
  const locked = await lockOpen(
    trx,
    changes.map((c) => c.face.id),
  );
  const now = new Map(locked.map((f) => [f.id, f]));
  // The groups that faces leave are made again. A face whose group is held stays for now.
  const leaving = [...new Set(changes.flatMap((c) => (moves(c) ? (c.face.groupId ?? []) : [])))];
  const groups = new Set(
    (
      await trx
        .selectFrom('faceGroup')
        .select('id')
        .where('id', '=', anyOf(leaving))
        .orderBy('id')
        .forNoKeyUpdate()
        .skipLocked()
        .execute()
    ).map((g) => g.id),
  );
  // Held against being marked stale until this is written: whoever marks one now, or is about to
  // name somebody as them, finds these faces where they are put here. No longer than that.
  const current = new Set(
    (await unchanged(trx, people).orderBy('id').forShare().skipLocked().execute()).map((p) => p.id),
  );
  const [done, left]: [Change[], Change[]] = [[], []];
  for (const change of changes) {
    const { face } = change;
    const is = now.get(face.id);
    // An answer given since they were read, a No as well, moved them or took them off for good.
    const holds =
      is !== undefined &&
      is.placedAt !== null &&
      is.groupId === face.groupId &&
      is.suggestedId === face.suggestedId &&
      change.people.every((id) => current.has(id)) &&
      (!moves(change) || face.groupId === null || groups.has(face.groupId));
    (holds ? done : left).push(change);
  }
  const moved = done.filter(moves);
  await write(
    step,
    moved.map((c) => c.to!),
  );
  await letGo(
    trx,
    done.filter((c) => c.to === null).map((c) => c.face.id),
  );
  // The person stays the same, so it keeps its `placed_at`: nobody's list changed.
  const kept = done.flatMap((c) => (c.to !== null && !moves(c) ? [c.to] : []));
  if (kept.length > 0) {
    await sql`update face set similarity = v.similarity
      from unnest(${kept.map((p) => p.id)}::uuid[], ${kept.map((p) => p.similarity)}::real[])
        as v(id, similarity)
      where face.id = v.id and face.state = 'open'`.execute(trx);
  }
  const emptier = [...new Set(moved.flatMap((c) => c.face.groupId ?? []))];
  await trx
    .updateTable('faceGroup')
    .set({ stale: true })
    .where('id', '=', anyOf(emptier))
    .execute();
  if (left.length === 0) return [];
  // Named, deleted or released meanwhile, they need nothing of this run.
  const placed = new Set(
    (
      await trx
        .selectFrom('face')
        .select('id')
        .where('id', '=', anyOf(left.map((c) => c.face.id)))
        .where('state', '=', 'open')
        .where('placedAt', 'is not', null)
        .execute()
    ).map((f) => f.id),
  );
  return [...new Set(left.flatMap((c) => (placed.has(c.face.id) ? c.people : [])))];
}

/** Makes the averages of stale groups again. True when there may be more than one run takes. */
async function averageGroups(steps: Steps): Promise<boolean> {
  let after: string | undefined;
  for (let taken = 0; taken < GROUPS_AT_ONCE; taken += GROUPS_PER_STEP) {
    const ids = await steps((step) => averageSomeGroups(step, after));
    if (ids.length < GROUPS_PER_STEP) return false;
    after = ids.at(-1);
  }
  return true;
}

/** The next stale groups after this id, by the open faces of their own layer only. */
async function averageSomeGroups({ trx }: Step, after: string | undefined): Promise<string[]> {
  const groups = await trx
    .selectFrom('faceGroup')
    .select(['id', 'ownerId'])
    .where('stale', '=', true)
    .where('model', '=', FACE_MODEL)
    .$if(after !== undefined, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(GROUPS_PER_STEP)
    .forNoKeyUpdate()
    .skipLocked()
    .execute();
  if (groups.length === 0) return [];
  const ids = groups.map((g) => g.id);
  // Before their faces are read, as with people.
  await trx.updateTable('faceGroup').set({ stale: false }).where('id', 'in', ids).execute();
  const averages: (Average & { id: string })[] = [];
  const empty: string[] = [];
  for (const { id, ownerId } of groups) {
    const faces = await comparable(trx)
      .select('blobFace.vector')
      .where('face.state', '=', 'open')
      .where('face.groupId', '=', id)
      .where(LAYER, 'is not distinct from', ownerId)
      .execute();
    if (faces.length === 0) empty.push(id);
    else averages.push({ id, ...average(faces.map((f) => vectorOf(f.vector))) });
  }
  await writeAverages(trx, averages);
  await dismiss(trx, empty);
  return ids;
}

/**
 * Takes groups away: their open faces wait again, and a group no face refers to is deleted. One
 * that somebody holds, or whose face somebody holds, stays, stale.
 */
async function dismiss(trx: Transaction<DB>, groupIds: readonly string[]): Promise<void> {
  if (groupIds.length === 0) return;
  // The lock deleting takes. Without it, a face just put back into a group by somebody else would
  // make the deletion wait for them.
  const groups = (
    await trx
      .selectFrom('faceGroup')
      .select('id')
      .where('id', '=', anyOf(groupIds))
      .orderBy('id')
      .forUpdate()
      .skipLocked()
      .execute()
  ).map((g) => g.id);
  const faces = await trx
    .selectFrom('face')
    .select(['id', 'state'])
    .where('groupId', '=', anyOf(groups))
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .execute();
  await letGo(
    trx,
    faces.filter((f) => f.state === 'open').map((f) => f.id),
  );
  const others = faces.filter((f) => f.state !== 'open').map((f) => f.id);
  if (others.length > 0) {
    await trx.updateTable('face').set({ groupId: null }).where('id', '=', anyOf(others)).execute();
  }
  await trx
    .deleteFrom('faceGroup')
    .where('id', '=', anyOf(groups))
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(selectFrom('face').select('face.id').whereRef('face.groupId', '=', 'faceGroup.id')),
      ),
    )
    .execute();
  await trx
    .updateTable('faceGroup')
    .set({ stale: true })
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('faceGroup')
        .select('id')
        .where('id', '=', anyOf(groupIds))
        .forNoKeyUpdate()
        .skipLocked(),
    )
    .execute();
}

/** Whether there are people left with stale averages, or new ones to compare but for `missed`. */
async function peopleLeft(trx: Transaction<DB>, missed: readonly string[]) {
  const { stale, compare } = await trx
    .selectNoFrom((eb) => [
      eb.exists(eb.selectFrom('person').select('id').where('facesStale', '=', true)).as('stale'),
      eb
        .exists(
          eb
            .selectFrom('person')
            .select('id')
            .where('facesCompare', 'is not', null)
            .where('id', '!=', sql<string>`all(${missed}::uuid[])`),
        )
        .as('compare'),
    ])
    .executeTakeFirstOrThrow();
  return { stale: Boolean(stale), compare: Boolean(compare) };
}

/** Places the first waiting faces; true when there is more to do that nobody else asks for. */
async function place(step: Step): Promise<boolean> {
  const { trx } = step;
  const locked = (
    await waiting(trx)
      .select('face.id')
      .orderBy('face.id')
      .limit(FACES_AT_ONCE + 1)
      .forUpdate('face')
      .skipLocked()
      .execute()
  ).map((f) => f.id);
  if (locked.length === 0) return false;
  // Read only once they are locked: whoever changes who sees a photo locks its faces after
  // that, so from here on they either did so before this query or will find the face placed.
  const faces = await waiting(trx)
    .select(['face.id', 'blobFace.vector', LAYER.as('layer')])
    .where('face.id', '=', anyOf(locked.slice(0, FACES_AT_ONCE)))
    .orderBy('face.id')
    .execute();
  const owners = [...new Set(faces.flatMap((f) => f.layer ?? []))];
  const people = await prototypes(trx, owners);
  const groups = await groupAverages(trx, owners);
  const refused = await refusals(
    trx,
    faces.map((f) => f.id),
  );
  const { rows: ids } = await sql<{ id: string }>`select uuidv7() as id
    from generate_series(1, ${faces.length}::int)`.execute(trx);
  const places: Place[] = [];
  const made = new Map<string, string | null>();
  const joined = new Set<string>();
  for (const [i, face] of faces.entries()) {
    if (i % BREATH === 0) await setImmediate();
    const { id, layer } = face;
    const vector = vectorOf(face.vector);
    const person = people.nearest(vector, layer, refused.get(id));
    if (person && person.similarity >= SUGGEST_AT) {
      places.push({ id, suggested: person.id, group: null, similarity: person.similarity });
      continue;
    }
    const near = groups.averages.nearest(vector, layer);
    if (near && near.similarity >= GROUP_AT) {
      places.push({ id, suggested: null, group: near.id, similarity: near.similarity });
      const owner = made.has(near.id) ? made.get(near.id) : groups.owners.get(near.id);
      // A private face in a family group must not show in what the family is compared with.
      if (owner === layer) {
        groups.averages.join(near.id, vector);
        joined.add(near.id);
      }
      continue;
    }
    const group = ids[i].id;
    groups.averages.add(group, layer, vector, 1);
    made.set(group, layer);
    places.push({ id, suggested: null, group, similarity: 1 });
  }
  if (made.size > 0) {
    await trx
      .insertInto('faceGroup')
      .values(
        [...made].map(([id, ownerId]) => {
          const { vector, size } = groups.averages.of(id)!;
          return {
            ...{ id, familyId: step.familyId, ownerId, size, model: FACE_MODEL },
            vector: vectorBytes(vector),
          };
        }),
      )
      .execute();
  }
  // A group or person somebody holds, or marked stale since they were read, may owe its average
  // to a photo hidden meanwhile: the faces like it wait for the next run.
  const old = places.flatMap((p) => (p.group !== null && !made.has(p.group) ? [p.group] : []));
  const free = new Set(
    (
      await trx
        .selectFrom('faceGroup')
        .select('id')
        .where('id', '=', anyOf(old))
        .where('stale', '=', false)
        .forNoKeyUpdate()
        .skipLocked()
        .execute()
    ).map((g) => g.id),
  );
  const asked = new Set(places.flatMap((p) => p.suggested ?? []));
  const known = new Set(
    (
      await trx
        .selectFrom('person')
        .select('id')
        .where('id', '=', anyOf([...asked]))
        .where('facesStale', '=', false)
        .orderBy('id')
        // Not a weaker one: it does not go together with the mark somebody is just making.
        .forShare()
        .skipLocked()
        .execute()
    ).map((p) => p.id),
  );
  await writeAverages(
    trx,
    [...joined].filter((id) => free.has(id)).map((id) => ({ id, ...groups.averages.of(id)! })),
  );
  await write(
    step,
    places.filter((p) =>
      p.suggested !== null ? known.has(p.suggested) : made.has(p.group!) || free.has(p.group!),
    ),
  );
  return locked.length > FACES_AT_ONCE || known.size < asked.size;
}

/** The people's averages that the family's layer and these owners' may be compared with. */
async function prototypes(trx: Transaction<DB>, owners: readonly string[]): Promise<Averages> {
  const averages = new Averages();
  const rows = await trx
    .selectFrom('facePrototype')
    .select(['personId', 'ownerId', 'vector', 'size'])
    .where((eb) => eb.or([eb('ownerId', 'is', null), eb('ownerId', '=', anyOf(owners))]))
    .orderBy('id')
    .execute();
  for (const p of rows) averages.add(p.personId, p.ownerId, vectorOf(p.vector), p.size);
  return averages;
}

/** The same for groups. */
async function groupAverages(trx: Transaction<DB>, owners: readonly string[]) {
  const averages = new Averages();
  const rows = await trx
    .selectFrom('faceGroup')
    .select(['id', 'ownerId', 'vector', 'size'])
    .where('model', '=', FACE_MODEL)
    .where((eb) => eb.or([eb('ownerId', 'is', null), eb('ownerId', '=', anyOf(owners))]))
    .orderBy('id')
    .execute();
  for (const g of rows) averages.add(g.id, g.ownerId, vectorOf(g.vector), g.size);
  return { averages, owners: new Map(rows.map((g) => [g.id, g.ownerId])) };
}

/** Who was refused for each of these faces. */
async function refusals(
  trx: Transaction<DB>,
  faceIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const rows = await trx
    .selectFrom('faceRefusal')
    .select(['faceId', 'personId'])
    .where('faceId', '=', anyOf(faceIds))
    .execute();
  const refused = new Map<string, Set<string>>();
  for (const { faceId, personId } of rows) {
    if (!refused.has(faceId)) refused.set(faceId, new Set());
    refused.get(faceId)!.add(personId);
  }
  return refused;
}

/** Locks those of `ids` that are open and that nobody holds. */
const lockOpen = (trx: Transaction<DB>, ids: readonly string[]) =>
  trx
    .selectFrom('face')
    .select(['id', 'groupId', 'suggestedId', 'placedAt'])
    .where('id', '=', anyOf(ids))
    .where('state', '=', 'open')
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .execute();

/** These wait for grouping again. */
async function letGo(trx: Transaction<DB>, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await trx
    .updateTable('face')
    .set({ groupId: null, suggestedId: null, similarity: null, placedAt: null })
    .where('id', '=', anyOf(ids))
    .where('state', '=', 'open')
    .execute();
}

async function write({ trx, now }: Step, places: readonly Place[]): Promise<void> {
  if (places.length === 0) return;
  await sql`update face
    set suggested_id = v.suggested, group_id = v.grouped, similarity = v.similarity,
      placed_at = ${now}
    from unnest(${places.map((p) => p.id)}::uuid[], ${places.map((p) => p.suggested)}::uuid[],
      ${places.map((p) => p.group)}::uuid[], ${places.map((p) => p.similarity)}::real[])
      as v(id, suggested, grouped, similarity)
    where face.id = v.id and face.state = 'open'`.execute(trx);
}

async function writeAverages(
  trx: Transaction<DB>,
  averages: readonly (Average & { id: string })[],
): Promise<void> {
  if (averages.length === 0) return;
  await sql`update face_group set vector = v.vector, size = v.size
    from unnest(${averages.map((a) => a.id)}::uuid[],
      ${averages.map((a) => vectorBytes(a.vector))}::bytea[],
      ${averages.map((a) => a.size)}::int[]) as v(id, vector, size)
    where face_group.id = v.id`.execute(trx);
}
