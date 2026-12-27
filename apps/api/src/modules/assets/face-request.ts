import { type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { type Box, SAME_FACE, overlap } from './face-place.js';
import { anyOf } from './ids.js';
import { FACES_RETRY, FACES_SOON, FIND_FACES, type FindFacesJob, GROUP_FACES } from './jobs.js';
import { MAX_IDS } from './trash/ids-input.js';

/**
 * The model photos are looked at with now; a blob looked at by another one is asked for again.
 * It is here and not with the engine because `faces` imports this module, never the other way.
 */
export const FACE_MODEL = 'buffalo_l';

/** A photo that could not be looked at is tried again this long after the last try. */
const FAILED_AGAIN = 30 * 24 * 60 * 60 * 1000;

/**
 * Ready blobs a live photo uses that nobody asked to look at yet, that another model looked at (or
 * failed to), or that failed 30 days ago (`faces_requested_at` is the last try then). Pending ones
 * have their job already.
 */
export function blobsToLookAt(trx: Transaction<DB>, now: Date) {
  return trx
    .selectFrom('blob')
    .select('blob.id')
    .where('blob.processingStatus', '=', 'ready')
    .where((eb) =>
      eb.or([
        eb('blob.facesStatus', 'is', null),
        eb.and([
          eb('blob.facesStatus', '!=', 'pending'),
          eb('blob.facesModel', 'is distinct from', FACE_MODEL),
        ]),
        eb.and([
          eb('blob.facesStatus', '=', 'failed'),
          eb('blob.facesRequestedAt', '<', new Date(now.getTime() - FAILED_AGAIN)),
        ]),
      ]),
    )
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('asset')
          .select('asset.id')
          .whereRef('asset.blobId', '=', 'blob.id')
          .where('asset.kind', '=', 'photo')
          .where('asset.deletedAt', 'is', null),
      ),
    );
}

/**
 * Seconds grouping waits after faces were found: the photos looked at meanwhile, one after another
 * in a first pass over an archive, are grouped by the same run. Whoever just uploaded one photo
 * sees its suggestion within 10 s all the same.
 */
export const GATHER_FOR = 5;

/**
 * Asks for the faces of photos on these blobs (A15), in `trx`. A ready blob never looked at, or
 * looked at by another model, becomes `pending` and gets a `face.find` job; one looked at gives
 * its faces to photos that have none, without a job. Processing asks when it settles, and a
 * pending blob's job gives faces to every photo there is, so those are left alone; only one that
 * waits in the backlog, when it is not the `backlog` that asks again, gets a second job that goes
 * before it. The queue has no singleton key: `faces_status` keeps a blob from being asked about
 * twice, and the later of two jobs finds nothing pending.
 */
export async function requestFaces(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  blobIds: string[],
  { now = new Date(), backlog = false }: { now?: Date; backlog?: boolean } = {},
): Promise<void> {
  if (blobIds.length === 0) return;
  // Processing and `face.find` settle a blob under FOR UPDATE: they either see the caller's photo
  // or are waited for here, and then what they left is seen. The lock the update below needs, from
  // the start: two requests both sharing the row would each wait for the other to let it go.
  const blobs = await trx
    .selectFrom('blob')
    .select(['id', 'facesStatus'])
    .where('id', 'in', blobIds)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  // Its own query: joined into the update, before statistics are gathered, PostgreSQL would
  // compare every blob with every photo, over and over.
  const toLookAt = (await blobsToLookAt(trx, now).where('blob.id', 'in', blobIds).execute()).map(
    (b) => b.id,
  );
  if (toLookAt.length > 0) {
    await trx
      .updateTable('blob')
      .set({ facesStatus: 'pending', facesError: null, facesRequestedAt: now })
      .where('id', 'in', toLookAt)
      .execute();
  }
  const asked = new Set(toLookAt);
  const behind = backlog
    ? []
    : blobs.filter((b) => b.facesStatus === 'pending' && !asked.has(b.id)).map((b) => b.id);
  for (const blobId of [...asked, ...(await behindOthers(trx, jobs, familyId, behind))]) {
    await jobs.send(trx, FIND_FACES, { familyId, blobId }, backlog ? FACES_RETRY : FACES_SOON);
  }
  let changed = 0;
  for (const { id, facesStatus } of blobs) {
    if (facesStatus !== 'ready' || asked.has(id)) continue;
    changed += (await spreadFaces(trx, familyId, id)).length;
  }
  if (changed > 0) await requestGrouping(trx, jobs, familyId, GATHER_FOR);
}

/** Those of these pending blobs without a job that goes before the backlog. */
async function behindOthers(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  blobIds: readonly string[],
): Promise<string[]> {
  if (blobIds.length === 0) return [];
  const soon = await jobs.waiting<FindFacesJob>(trx, FIND_FACES, { familyId }, FACES_SOON.priority);
  const ids = new Set(soon.map((job) => job.data.blobId));
  return blobIds.filter((id) => !ids.has(id));
}

/**
 * Asks for the family's faces to be grouped, in `trx`, `startAfter` seconds from now. A run does
 * what everybody asked for before it began, and one that finds nothing to do is cheap. No job is
 * left out because another waits: that one might begin before this transaction is through.
 */
export async function requestGrouping(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  startAfter = 0,
): Promise<void> {
  await jobs.send(trx, GROUP_FACES, { familyId }, { startAfter });
}

/**
 * Who sees these photos changed, or they are back: their open faces wait for grouping again, and
 * the groups and people their faces told about are stale; asks for grouping when there are any.
 * The photos are locked by the caller, already changed.
 */
export async function releaseFaces(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  assetIds: string[],
): Promise<void> {
  if (assetIds.length === 0) return;
  const faces = await lockFaces(trx, assetIds);
  if (faces.length === 0) return;
  const open = faces.filter((f) => f.state === 'open').map((f) => f.id);
  if (open.length > 0) {
    await trx
      .updateTable('face')
      .set({ groupId: null, suggestedId: null, similarity: null, placedAt: null })
      .where('id', 'in', open)
      .execute();
  }
  await markStale(trx, faces);
  await requestGrouping(trx, jobs, familyId);
}

/**
 * A card is about to be deleted: the faces named as this person, whoever sees them, are open
 * again, and they and those suggested to be them wait for grouping; asks for it when there are
 * any. Called before the card is locked, since a face is locked before its person: deleted the
 * other way round, the card met everyone who changes faces.
 */
export async function releasePerson(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  personId: string,
): Promise<void> {
  const photos = await trx
    .selectFrom('asset')
    .select('id')
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('face')
        .select('assetId')
        .where('personId', '=', personId)
        .where('state', '=', 'named'),
    )
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  const faces = await trx
    .selectFrom('face')
    .select('id')
    .where((eb) => eb.or([eb('personId', '=', personId), eb('suggestedId', '=', personId)]))
    .orderBy('id')
    .forUpdate()
    .execute();
  if (faces.length === 0) return;
  const now = new Date();
  await trx
    .updateTable('face')
    .set({
      state: sql`case state when 'named' then 'open' else state end`,
      ...{ personId: null, namedBy: null, suggestedId: null, similarity: null, placedAt: null },
      updatedAt: now,
    })
    .where('id', '=', anyOf(faces.map((f) => f.id)))
    .execute();
  await trx
    .updateTable('asset')
    .set({ updatedAt: now })
    .where('id', '=', anyOf(photos.map((p) => p.id)))
    .execute();
  await requestGrouping(trx, jobs, familyId);
}

/**
 * These assets are out of the trash. Nobody looks at a photo in there, nor compares its faces:
 * both are due now.
 */
export async function facesAreBack(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  assetIds: readonly string[],
): Promise<void> {
  // Everything a member had may come back at once.
  for (let from = 0; from < assetIds.length; from += MAX_IDS) {
    const photos = await trx
      .selectFrom('asset')
      .select(['id', 'blobId'])
      .where('id', 'in', assetIds.slice(from, from + MAX_IDS))
      .where('kind', '=', 'photo')
      .execute();
    await requestFaces(
      trx,
      jobs,
      familyId,
      photos.map((p) => p.blobId),
    );
    await releaseFaces(
      trx,
      jobs,
      familyId,
      photos.map((p) => p.id),
    );
  }
}

/**
 * The faces of these photos that averages may be made of, locked. The lock is what keeps the
 * grouping job honest: it reads who sees a photo only after locking its faces, so it either saw
 * the caller's change or put the faces where the caller now finds them.
 */
export function lockFaces(trx: Transaction<DB>, assetIds: readonly string[]) {
  return trx
    .selectFrom('face')
    .select(['id', 'state', 'groupId', 'personId'])
    .where('assetId', 'in', assetIds)
    .where('state', '!=', 'deleted')
    .orderBy('id')
    .forUpdate()
    .execute();
}

/**
 * The averages these faces went into are made again by the next grouping. Everyone who changes
 * faces locks in this order: photos, faces, groups, people, each by id.
 */
export async function markStale(
  trx: Transaction<DB>,
  faces: readonly { groupId: string | null; personId: string | null }[],
): Promise<void> {
  const groups = [...new Set(faces.flatMap((f) => f.groupId ?? []))];
  if (groups.length > 0) {
    await trx
      .selectFrom('faceGroup')
      .select('id')
      .where('id', 'in', groups)
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
    await trx.updateTable('faceGroup').set({ stale: true }).where('id', 'in', groups).execute();
  }
  const people = [...new Set(faces.flatMap((f) => f.personId ?? []))];
  if (people.length > 0) {
    await trx
      .selectFrom('person')
      .select('id')
      .where('id', 'in', people)
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
    await trx.updateTable('person').set({ facesStale: true }).where('id', 'in', people).execute();
  }
}

/**
 * Gives every photo of a looked-at blob its `face` rows, and returns the photos whose faces
 * changed; the caller sends `face.group` for them. After another model looked, the faces a photo
 * had lost their `blob_face`: each takes over the found one at its place, so names, deletions
 * and refusals stay, while an open one is compared anew, and one no longer found goes. Where
 * somebody drew a face, no second one is made. Documents are left alone until they are photos.
 */
export async function spreadFaces(
  trx: Transaction<DB>,
  familyId: string,
  blobId: string,
): Promise<string[]> {
  const found = await trx
    .selectFrom('blobFace')
    .select(['id', 'x', 'y', 'w', 'h'])
    .where('blobId', '=', blobId)
    .orderBy('id')
    .execute();
  const rows = await trx
    .selectFrom('asset')
    .leftJoin('face', 'face.assetId', 'asset.id')
    .select(['asset.id as assetId', 'face.id', 'face.blobFaceId', 'face.source', 'face.state'])
    .select(['face.personId', 'face.x', 'face.y', 'face.w', 'face.h'])
    .where('asset.blobId', '=', blobId)
    .where('asset.kind', '=', 'photo')
    .orderBy('asset.id')
    .execute();
  const now = new Date();
  const changed: string[] = [];
  const relinked: { groupId: null; personId: string | null }[] = [];
  for (const assetId of new Set(rows.map((r) => r.assetId))) {
    const had = rows.flatMap(({ x, y, w, h, ...r }) =>
      r.assetId === assetId && r.id !== null
        ? [{ ...r, id: r.id, box: { x: x!, y: y!, w: w!, h: h! } }]
        : [],
    );
    const linked = new Set(had.map((f) => f.blobFaceId));
    const fresh = found.flatMap(({ id, ...box }) => (linked.has(id) ? [] : [{ id, box }]));
    const lost = had.filter((f) => f.source === 'found' && f.blobFaceId === null);
    const pairs = samePlaces(lost, fresh);
    for (const [face, { id: blobFaceId, box }] of pairs) {
      await trx
        .updateTable('face')
        .set({
          blobFaceId,
          ...box,
          updatedAt: now,
          ...(face.state === 'open' && {
            groupId: null,
            suggestedId: null,
            similarity: null,
            placedAt: null,
          }),
        })
        .where('id', '=', face.id)
        .execute();
      relinked.push({ groupId: null, personId: face.personId });
    }
    const gone = lost.filter((f) => f.state === 'open' && !pairs.has(f)).map((f) => f.id);
    if (gone.length > 0) {
      await trx.deleteFrom('face').where('id', 'in', gone).execute();
    }
    const taken = new Set([...pairs.values()].map((f) => f.id));
    const drawn = had.filter((f) => f.source === 'drawn');
    const added = fresh.filter(
      (f) => !taken.has(f.id) && drawn.every((d) => overlap(d.box, f.box) < SAME_FACE),
    );
    if (added.length > 0) {
      await trx
        .insertInto('face')
        .values(
          added.map((f) => ({ familyId, assetId, blobFaceId: f.id, ...f.box, source: 'found' })),
        )
        // Another request for the same bytes, at the same moment, gave them already.
        .onConflict((oc) => oc.columns(['assetId', 'blobFaceId']).doNothing())
        .execute();
    }
    if (pairs.size + gone.length + added.length > 0) changed.push(assetId);
  }
  if (changed.length > 0) {
    await trx.updateTable('asset').set({ updatedAt: now }).where('id', 'in', changed).execute();
  }
  // A named face has another vector now.
  await markStale(trx, relinked);
  return changed;
}

/** Which found face each of `lost` is now, the closest first; each is used once. */
function samePlaces<A extends { box: Box }, B extends { box: Box }>(
  lost: readonly A[],
  found: readonly B[],
): Map<A, B> {
  const pairs = new Map<A, B>();
  const used = new Set<B>();
  const near = lost
    .flatMap((a) => found.map((b) => ({ a, b, by: overlap(a.box, b.box) })))
    .filter((p) => p.by >= SAME_FACE)
    .sort((p, q) => q.by - p.by);
  for (const { a, b } of near) {
    if (pairs.has(a) || used.has(b)) continue;
    pairs.set(a, b);
    used.add(b);
  }
  return pairs;
}
