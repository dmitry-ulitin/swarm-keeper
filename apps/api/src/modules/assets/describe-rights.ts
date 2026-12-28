import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { memberCan } from '../identity/index.js';

/** Whether the caller's family role lets them describe files (title, description, tags…). */
export interface DescribeRights {
  /** The family's (member and up). */
  create: boolean;
  /** Their own. */
  updateOwn: boolean;
}

export async function describeRights(
  trx: Transaction<DB>,
  ctx: FamilyContext,
): Promise<DescribeRights> {
  const can = (action: string) => memberCan(trx, ctx.familyId, ctx.userId, 'asset', action);
  return { create: await can('create'), updateOwn: await can('update') };
}

/**
 * The owner describes their own file; anyone who uploads, a family one. A private file is visible
 * to its owner alone, so only they ever get here for it.
 */
export function mayDescribe(
  ctx: FamilyContext,
  rights: DescribeRights,
  asset: { ownerId: string | null; visibility: string },
): boolean {
  if (asset.ownerId === ctx.userId) return rights.updateOwn;
  return asset.visibility === 'family' && rights.create;
}
