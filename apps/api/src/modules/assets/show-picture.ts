import { type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { RENDER_EDITS, RENDER_RETRY } from './jobs.js';
import type { PictureEdits } from './picture-edits.js';
import { dropUnusedBlobs } from './trash/purge.service.js';

/**
 * Makes an asset show a corrected copy (its blob is there, ready), or with `null` its uploaded
 * file again; what was asked for before is settled by it. A copy shown until now is erased. The
 * caller holds the asset's lock.
 */
export async function showPicture(
  trx: Transaction<DB>,
  _jobs: JobsService,
  familyId: string,
  assetId: string,
  next: { blobId: string; edits: PictureEdits } | null,
): Promise<void> {
  const was = await trx
    .selectFrom('asset')
    .select(['blobId', 'originalBlobId'])
    .where('id', '=', assetId)
    .executeTakeFirstOrThrow();
  const uploaded = was.originalBlobId ?? was.blobId;
  const shown = next?.blobId ?? uploaded;
  const settled = { editsWanted: null, editsError: null, updatedAt: new Date() };
  if (shown === was.blobId) {
    await trx.updateTable('asset').set(settled).where('id', '=', assetId).execute();
    return;
  }
  // As everyone who changes both: the asset first, then its blobs by id.
  await trx
    .selectFrom('blob')
    .select('id')
    .where('id', 'in', [...new Set([was.blobId, uploaded, shown])])
    .orderBy('id')
    .forUpdate()
    .execute();
  await trx
    .updateTable('asset')
    .set({
      ...settled,
      blobId: shown,
      originalBlobId: next ? uploaded : null,
      edits: next ? JSON.stringify(next.edits) : null,
      pictureVersion: sql`picture_version + 1`,
    })
    .where('id', '=', assetId)
    .execute();
  if (was.originalBlobId !== null) await dropUnusedBlobs(trx, familyId, [was.blobId]);
}

/** Asks for a corrected copy; until it is made, the asset shows what it did. */
export async function requestCopy(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  assetId: string,
  edits: PictureEdits,
): Promise<void> {
  await trx
    .updateTable('asset')
    .set({ editsWanted: JSON.stringify(edits), editsError: null, updatedAt: new Date() })
    .where('id', '=', assetId)
    .execute();
  // Chosen here, not by the job: its retries write over the same objects.
  const { rows } = await sql<{ id: string }>`select uuidv7() as id`.execute(trx);
  await jobs.send(
    trx,
    RENDER_EDITS,
    { familyId, assetId, blobId: rows[0]!.id, edits },
    RENDER_RETRY,
  );
}
