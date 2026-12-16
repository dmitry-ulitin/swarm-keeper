import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../../database/index.js';
import { memberCan } from '../../identity/index.js';

/** What the caller may move to the trash: their own assets, and others' family ones. */
export interface DeleteRights {
  own: boolean;
  others: boolean;
}

export async function deleteRights(
  trx: Transaction<DB>,
  ctx: FamilyContext,
): Promise<DeleteRights> {
  return {
    own: await memberCan(trx, ctx.familyId, ctx.userId, 'asset', 'delete'),
    others: await memberCan(trx, ctx.familyId, ctx.userId, 'asset', 'manage'),
  };
}

/**
 * Whether the caller may delete a visible asset. Another member's asset the caller can see is
 * always a family one: private assets are their owner's alone.
 */
export function mayDelete(
  rights: DeleteRights,
  ctx: FamilyContext,
  asset: { ownerId: string | null },
): boolean {
  return asset.ownerId === ctx.userId ? rights.own : rights.others;
}
