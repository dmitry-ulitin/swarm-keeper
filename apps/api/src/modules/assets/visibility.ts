import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

/**
 * The assets `ctx`'s user may see: not deleted, and shared with the family or their own.
 * Private assets are their owner's alone, whatever the role. Use inside `FamilyDb.run`.
 */
export function visibleAssets(trx: Transaction<DB>, ctx: FamilyContext) {
  return trx
    .selectFrom('asset')
    .where('asset.deletedAt', 'is', null)
    .where((eb) =>
      eb.or([eb('asset.ownerId', '=', ctx.userId), eb('asset.visibility', '=', 'family')]),
    );
}
