import { setImmediate } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { FACE_MODEL, type GroupFacesJob, requestGrouping } from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { type Average, Averages, GROUP_AT, SUGGEST_AT, average, clusters } from './grouping.js';
import { vectorBytes, vectorOf } from './vectors.js';

/** Waiting faces placed by one run. */
const FACES_AT_ONCE = 500;
/** People, and groups, whose averages one run makes again. */
const PEOPLE_AT_ONCE = 50;
const GROUPS_AT_ONCE = 500;
/** Vectors read at once while going through every face placed before. */
const READ_AT_ONCE = 2000;
/** Seconds until a run looks again at faces somebody held: soon, but not over and over. */
const HELD_FOR = 10;
/** Faces compared before others get their turn in this process. */
const BREATH = 50;

interface Run {
  trx: Transaction<DB>;
  familyId: string;
  /**
   * The `placed_at` of every face this run gives another group or suggestion. Taken when no other
   * run is under way, so what a list showed before is never as late as what comes after.
   */
  now: Date;
}

/** A face's new place: `suggested` or `group`, the other one null. */
interface Place {
  id: string;
  suggested: string | null;
  group: string | null;
  similarity: number;
}

/** What `Run` compares: open and named faces with a vector of this model, on shown photos. */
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

const anyOf = (ids: readonly string[]) => sql<string>`any(${ids}::uuid[])`;

/** Whether `face.group` has anything to do for the family of `trx`. */
export async function needsGrouping(trx: Transaction<DB>): Promise<boolean> {
  const { needed } = await trx
    .selectNoFrom((eb) =>
      eb
        .or([
          eb.exists(waiting(trx).select('face.id')),
          eb.exists(eb.selectFrom('person').select('id').where('facesStale', '=', true)),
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
 * as the system actor, one run per family at a time, and does nothing when nothing waits.
 *
 * Averages are kept in layers: the family's are made of faces on family photos only, and those of
 * a private photo are its owner's alone. A face on a family photo is compared with the family's,
 * so nothing the family sees rests on a private photo.
 *
 * Answers, purges and changes of visibility lock faces, then groups, then people, and may do so
 * while a run is under way. So once it began a run never waits for a row somebody else holds: it
 * skips those faces, groups and people. Whoever changes faces or marks groups sends `face.group`
 * when done; those who edit a person's card do not, so for them the run asks for another itself.
 * A placed face it had to skip waits for nothing any more, whatever its holder does: the people
 * it should have been compared with stay stale, and a later run comes back for it.
 */
@Injectable()
export class GroupFaces {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async run({ familyId }: GroupFacesJob): Promise<void> {
    await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`${familyId}:face.group`}, 0))`.execute(
        trx,
      );
      if (!(await needsGrouping(trx))) return;
      // New rows refer to the family; someone holding it (hiding all they have) may go on to
      // lock faces. Waited for now, while this run holds nothing they could want.
      await trx
        .selectFrom('organization')
        .select('id')
        .where('id', '=', familyId)
        .forKeyShare()
        .execute();
      const run: Run = { trx, familyId, now: new Date() };
      await dropFormerModels(run);
      const missed = await averagePeople(run);
      const moreGroups = await averageGroups(run);
      // Faces are compared with averages that are up to date: the rest of these come first.
      const again = moreGroups || (await anyStalePeople(trx)) || (await place(run));
      if (missed.length > 0) {
        // Last, as faces are placed beside up-to-date people only, and theirs are; the next run
        // goes through the placed faces for them once more.
        await trx
          .updateTable('person')
          .set({ facesStale: true })
          .where('id', 'in', missed)
          .execute();
      }
      if (again || missed.length > 0) {
        // Not at once when something is held: with many people it would be the same ones each time.
        await requestGrouping(trx, this.jobs, familyId, missed.length > 0 ? HELD_FOR : 0);
      }
    });
  }
}

/** Averages of another model say nothing about today's vectors: they go, and all are made anew. */
async function dropFormerModels({ trx }: Run): Promise<void> {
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

/**
 * Makes the averages of stale people again, and looks which placed faces they change. Returns
 * those of them whose faces it could not all change.
 */
async function averagePeople(run: Run): Promise<string[]> {
  const { trx, familyId } = run;
  const ids = (
    await trx
      .selectFrom('person')
      .select('id')
      .where('facesStale', '=', true)
      .orderBy('id')
      .limit(PEOPLE_AT_ONCE)
      .forNoKeyUpdate()
      .skipLocked()
      .execute()
  ).map((p) => p.id);
  if (ids.length === 0) return [];
  // Before their faces are read: a name given from now on waits for this run, and marks again.
  await trx.updateTable('person').set({ facesStale: false }).where('id', 'in', ids).execute();
  await trx.deleteFrom('facePrototype').where('personId', 'in', ids).execute();
  const people = new Map<string, Averages>();
  for (const personId of ids) {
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
    const averages = new Averages();
    for (const [ownerId, vectors] of layers) {
      const made = clusters(vectors);
      for (const { vector, size } of made) averages.add(personId, ownerId, vector, size);
      await trx
        .insertInto('facePrototype')
        .values(
          made.map(({ vector, size }) => ({
            ...{ familyId, personId, ownerId, size, model: FACE_MODEL },
            vector: vectorBytes(vector),
          })),
        )
        .execute();
    }
    people.set(personId, averages);
    await setImmediate();
  }
  return compareAgain(run, people);
}

/**
 * Faces placed before, against these people's new averages. A suggestion no longer alike enough
 * waits again; one of a group, or alike another person more, is suggested the nearest of these.
 * Returns the people with faces that could not be changed now.
 */
async function compareAgain(run: Run, people: ReadonlyMap<string, Averages>): Promise<string[]> {
  const { trx } = run;
  const refused = await refusals(trx, { people: [...people.keys()] });
  const ids = (
    await comparable(trx)
      .select('face.id')
      .where('face.state', '=', 'open')
      .where('face.placedAt', 'is not', null)
      .orderBy('face.id')
      .execute()
  ).map((f) => f.id);
  const missed = new Set<string>();
  for (let from = 0; from < ids.length; from += READ_AT_ONCE) {
    const faces = await comparable(trx)
      .select(['face.id', 'face.groupId', 'face.suggestedId', 'face.similarity'])
      .select(['blobFace.vector', LAYER.as('layer')])
      .where('face.id', '=', anyOf(ids.slice(from, from + READ_AT_ONCE)))
      .execute();
    const places: Place[] = [];
    const released: string[] = [];
    const refreshed: Place[] = [];
    for (const [i, face] of faces.entries()) {
      if (i % BREATH === 0) await setImmediate();
      const vector = vectorOf(face.vector);
      const has = face.suggestedId;
      let similarity = has === null ? -1 : (face.similarity ?? -1);
      if (has !== null && people.has(has)) {
        similarity = people.get(has)!.nearest(vector, face.layer)?.similarity ?? -1;
        if (similarity < SUGGEST_AT) {
          released.push(face.id);
          continue;
        }
      }
      let suggested = has;
      for (const [personId, averages] of people) {
        if (personId === has || refused.get(face.id)?.has(personId)) continue;
        const by = averages.nearest(vector, face.layer)?.similarity ?? -1;
        if (by >= SUGGEST_AT && by > similarity) {
          suggested = personId;
          similarity = by;
        }
      }
      if (suggested !== has) {
        places.push({ id: face.id, suggested, group: null, similarity });
      } else if (has !== null && people.has(has)) {
        refreshed.push({ id: face.id, suggested, group: null, similarity });
      }
    }
    const skipped = new Set(await replace(run, faces, places, released, refreshed));
    // Whom each was to leave, and whom it was to go to.
    for (const { id, suggested } of [
      ...faces.map((f) => ({ id: f.id, suggested: f.suggestedId })),
      ...places,
    ]) {
      if (skipped.has(id) && suggested !== null && people.has(suggested)) missed.add(suggested);
    }
  }
  return [...missed];
}

/**
 * Writes what `compareAgain` found for `faces`, where they still are as it read them. Returns the
 * others that are still placed somewhere: held by somebody, or just moved by an answer.
 */
async function replace(
  run: Run,
  faces: readonly { id: string; groupId: string | null; suggestedId: string | null }[],
  places: readonly Place[],
  released: readonly string[],
  refreshed: readonly Place[],
): Promise<string[]> {
  const { trx } = run;
  const read = new Map(faces.map((f) => [f.id, f]));
  const wanted = [...[...places, ...refreshed].map((p) => p.id), ...released];
  const locked = await lockOpen(trx, wanted);
  // The groups that faces leave are made again. A face whose group is held stays for now.
  const leaving = [...new Set(places.flatMap((p) => read.get(p.id)!.groupId ?? []))];
  const groups = new Set(
    (
      await trx
        .selectFrom('faceGroup')
        .select('id')
        .where('id', '=', anyOf(leaving))
        .forNoKeyUpdate()
        .skipLocked()
        .execute()
    ).map((g) => g.id),
  );
  // An answer given since they were read moved them, or took them off for good.
  const same = new Set(
    locked
      .filter((f) => {
        const was = read.get(f.id)!;
        return (
          f.placedAt !== null && f.groupId === was.groupId && f.suggestedId === was.suggestedId
        );
      })
      .map((f) => f.id),
  );
  for (const { id } of places) {
    const { groupId } = read.get(id)!;
    if (groupId !== null && !groups.has(groupId)) same.delete(id);
  }
  const moved = places.filter((p) => same.has(p.id));
  await write(run, moved);
  await letGo(
    trx,
    released.filter((id) => same.has(id)),
  );
  // The person stays the same, so it keeps its `placed_at`: nobody's list changed.
  const kept = refreshed.filter((p) => same.has(p.id));
  if (kept.length > 0) {
    await sql`update face set similarity = v.similarity
      from unnest(${kept.map((p) => p.id)}::uuid[], ${kept.map((p) => p.similarity)}::real[])
        as v(id, similarity)
      where face.id = v.id and face.state = 'open'`.execute(trx);
  }
  const left = [...new Set(moved.flatMap((p) => read.get(p.id)!.groupId ?? []))];
  await trx.updateTable('faceGroup').set({ stale: true }).where('id', '=', anyOf(left)).execute();
  const others = wanted.filter((id) => !same.has(id));
  if (others.length === 0) return [];
  // Named, deleted or released meanwhile, they need nothing of this run.
  const placed = await trx
    .selectFrom('face')
    .select('id')
    .where('id', '=', anyOf(others))
    .where('state', '=', 'open')
    .where('placedAt', 'is not', null)
    .execute();
  return placed.map((f) => f.id);
}

/**
 * Makes the averages of stale groups again, of the open faces of their own layer only. True when
 * there may be more of them than one run takes.
 */
async function averageGroups({ trx }: Run): Promise<boolean> {
  const groups = await trx
    .selectFrom('faceGroup')
    .select(['id', 'ownerId'])
    .where('stale', '=', true)
    .where('model', '=', FACE_MODEL)
    .orderBy('id')
    .limit(GROUPS_AT_ONCE)
    .forNoKeyUpdate()
    .skipLocked()
    .execute();
  if (groups.length === 0) return false;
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
    if (faces.length === 0) {
      empty.push(id);
    } else {
      averages.push({ id, ...average(faces.map((f) => vectorOf(f.vector))) });
      await setImmediate();
    }
  }
  await writeAverages(trx, averages);
  await dismiss(trx, empty);
  return groups.length === GROUPS_AT_ONCE;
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

const anyStalePeople = async (trx: Transaction<DB>) =>
  (await trx
    .selectFrom('person')
    .select('id')
    .where('facesStale', '=', true)
    .limit(1)
    .executeTakeFirst()) !== undefined;

/** Places the first waiting faces; true when there is more to do that nobody else asks for. */
async function place(run: Run): Promise<boolean> {
  const { trx } = run;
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
  const refused = await refusals(trx, { faces: faces.map((f) => f.id) });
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
            ...{ id, familyId: run.familyId, ownerId, size, model: FACE_MODEL },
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
        .forKeyShare()
        .skipLocked()
        .execute()
    ).map((p) => p.id),
  );
  await writeAverages(
    trx,
    [...joined].filter((id) => free.has(id)).map((id) => ({ id, ...groups.averages.of(id)! })),
  );
  await write(
    run,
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

/** Who was refused for which face: those of some faces, or of some people. */
async function refusals(
  trx: Transaction<DB>,
  of: { faces: readonly string[] } | { people: readonly string[] },
): Promise<Map<string, Set<string>>> {
  const rows = await trx
    .selectFrom('faceRefusal')
    .select(['faceId', 'personId'])
    .where((eb) =>
      'faces' in of ? eb('faceId', '=', anyOf(of.faces)) : eb('personId', '=', anyOf(of.people)),
    )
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

async function write({ trx, now }: Run, places: readonly Place[]): Promise<void> {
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
