import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { type Box, SAME_FACE, overlap } from './face-place.js';
import { FACES_RETRY, FIND_FACES, GROUP_FACES } from './jobs.js';

/**
 * The model photos are looked at with now; a blob looked at by another one is asked for again.
 * It is here and not with the engine because `faces` imports this module, never the other way.
 */
export const FACE_MODEL = 'buffalo_l';

/**
 * Ready blobs a live photo uses that nobody asked to look at yet, or that another model looked
 * at (or failed to). Pending ones have their job already.
 */
export function blobsToLookAt(trx: Transaction<DB>) {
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
 * Asks for the faces of photos on these blobs (A15), in `trx`. A ready blob never looked at, or
 * looked at by another model, becomes `pending` and gets a `face.find` job; one looked at gives
 * its faces to photos that have none, without a job. Anything else is left alone: processing
 * asks when it settles, and a pending blob's job gives faces to every photo there is.
 */
export async function requestFaces(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  blobIds: string[],
  now: Date = new Date(),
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
  const toLookAt = (await blobsToLookAt(trx).where('blob.id', 'in', blobIds).execute()).map(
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
  for (const blobId of asked) {
    await jobs.send(trx, FIND_FACES, { familyId, blobId }, FACES_RETRY);
  }
  let changed = 0;
  for (const { id, facesStatus } of blobs) {
    if (facesStatus !== 'ready' || asked.has(id)) continue;
    changed += (await spreadFaces(trx, familyId, id)).length;
  }
  if (changed > 0) await jobs.send(trx, GROUP_FACES, { familyId });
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
    .select(['face.x', 'face.y', 'face.w', 'face.h'])
    .where('asset.blobId', '=', blobId)
    .where('asset.kind', '=', 'photo')
    .orderBy('asset.id')
    .execute();
  const now = new Date();
  const changed: string[] = [];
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
