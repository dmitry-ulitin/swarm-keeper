import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

export type Visibility = 'private' | 'family';

/** Only an asset's owner changes who sees it, whatever their role. */
export function mayChangeVisibility(
  ctx: FamilyContext,
  asset: { ownerId: string | null },
): boolean {
  return asset.ownerId === ctx.userId;
}

/**
 * The assets `ctx`'s user may see: not deleted, and shared with the family or their own.
 * Private assets are their owner's alone, whatever the role. Use inside `FamilyDb.run`.
 * The pages of a document (A8d) are left out: to the archive they are parts of it, no assets.
 */
export function visibleAssets(trx: Transaction<DB>, ctx: FamilyContext) {
  return visibleWithPages(trx, ctx).where('asset.pageOf', 'is', null);
}

/** `visibleAssets` with the pages of documents, for what works on one picture or one file. */
export function visibleWithPages(trx: Transaction<DB>, ctx: FamilyContext) {
  return trx
    .selectFrom('asset')
    .where('asset.deletedAt', 'is', null)
    .where((eb) =>
      eb.or([eb('asset.ownerId', '=', ctx.userId), eb('asset.visibility', '=', 'family')]),
    );
}
