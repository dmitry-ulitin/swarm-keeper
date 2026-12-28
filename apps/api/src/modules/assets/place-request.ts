import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { NAME_PLACES } from './jobs.js';

/**
 * Asks for the names of the places of a family's photos (A11h), in `trx`. A run names every photo
 * that waits when it begins; no job is left out because another waits, as that one might begin
 * before this transaction is through.
 */
export async function requestPlaces(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
): Promise<void> {
  await jobs.send(trx, NAME_PLACES, { familyId });
}
