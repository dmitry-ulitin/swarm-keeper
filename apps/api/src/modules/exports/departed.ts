import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { TRASH_DAYS } from '../identity/index.js';

const DAY_MS = 86_400_000;

/**
 * The private files that left the family's sight with their owner, who is no longer a member:
 * the only thing such a person still reaches here, until the day they are erased. What they had
 * put in the trash themselves before leaving is not among them. The pages of a document (A8d) are
 * among them beside it: they left together.
 */
export function departedAssets(trx: Transaction<DB>, ctx: FamilyContext, now = new Date()) {
  return trx
    .selectFrom('asset')
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.ownerId', '=', ctx.userId)
    .where('asset.visibility', '=', 'private')
    .where('asset.trashedWithMember', '=', true)
    .where('asset.deletedAt', '>', new Date(now.getTime() - TRASH_DAYS * DAY_MS));
}

/** When the first of them is erased; null when none is left. */
export async function eraseDate(trx: Transaction<DB>, ctx: FamilyContext): Promise<Date | null> {
  const row = await departedAssets(trx, ctx)
    .select((eb) => eb.fn.min('asset.deletedAt').as('first'))
    .executeTakeFirst();
  return row?.first ? new Date(new Date(row.first).getTime() + TRASH_DAYS * DAY_MS) : null;
}
