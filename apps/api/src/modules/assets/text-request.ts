import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { EXTRACT_RETRY, EXTRACT_TEXT } from './jobs.js';

/**
 * Asks once for the text of ready blobs that a document uses (A8b): those whose text nobody asked
 * for yet become `pending`, with the time asked, and get an `asset.extract-text` job in `trx`.
 * A blob already pending, ready or failed, or not processed yet, is left alone (processing asks
 * when it settles). Returns the blobs asked for.
 */
export async function requestText(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  blobIds: string[],
  now: Date = new Date(),
): Promise<string[]> {
  if (blobIds.length === 0) return [];
  const asked = await trx
    .updateTable('blob')
    .set({ textStatus: 'pending', textRequestedAt: now })
    .where('id', 'in', blobIds)
    .where('textStatus', 'is', null)
    .where('processingStatus', '=', 'ready')
    .returning('id')
    .execute();
  for (const { id: blobId } of asked) {
    await jobs.send(trx, EXTRACT_TEXT, { familyId, blobId }, EXTRACT_RETRY);
  }
  return asked.map((b) => b.id);
}
