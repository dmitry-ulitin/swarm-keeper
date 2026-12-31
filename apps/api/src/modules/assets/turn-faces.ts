import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { releaseFaces } from './face-request.js';
import { CROP_FACE, FACES_RETRY } from './jobs.js';
import { type Turn, turnBox } from './picture-edits.js';
import { orphanKeys } from './trash/purge.service.js';

/**
 * Moves an asset's faces to where they are on its turned picture (A8c), in `trx`, the asset locked:
 * names, refusals and deletions stay. A found one lets go of what was found on the former picture:
 * once faces are looked for on this one, it takes the one at its place (`spreadFaces`). A drawn one
 * gets its picture cut out again, under another key: browsers keep what a key gave them.
 */
export async function turnFaces(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  assetId: string,
  by: Turn,
): Promise<void> {
  if (by === 0) return;
  // Locks them in the order everyone does, and the averages they went into are made again.
  await releaseFaces(trx, jobs, familyId, [assetId]);
  // Deleted ones too: they keep their place from being found as a new face, and may come back.
  const faces = await trx
    .selectFrom('face')
    .select(['id', 'source', 'pictureKey', 'x', 'y', 'w', 'h'])
    .where('assetId', '=', assetId)
    .orderBy('id')
    .forUpdate()
    .execute();
  await orphanKeys(
    trx,
    familyId,
    faces.flatMap((face) => face.pictureKey ?? []),
  );
  const now = new Date();
  for (const { id, source, x, y, w, h } of faces) {
    await trx
      .updateTable('face')
      .set({
        ...turnBox({ x, y, w, h }, by),
        updatedAt: now,
        ...(source === 'drawn' ? { pictureKey: null } : { blobFaceId: null }),
      })
      .where('id', '=', id)
      .execute();
    if (source === 'drawn') {
      await jobs.send(trx, CROP_FACE, { familyId, faceId: id }, FACES_RETRY);
    }
  }
}
