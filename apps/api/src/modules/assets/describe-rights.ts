import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { memberCan } from '../identity/index.js';
import { visibleAssets } from './visibility.js';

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

/**
 * Locks photos and videos for the rest of the transaction, in one order whatever the request's.
 * Refuses all of them for one the caller does not see (404) or may not describe (403).
 */
export async function lockToDescribe(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: readonly string[],
): Promise<void> {
  const rows = await visibleAssets(trx, ctx)
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.kind', 'in', ['photo', 'video'])
    .where('asset.id', 'in', ids)
    .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
    .orderBy('asset.id')
    .forUpdate()
    .execute();
  const found = new Map(rows.map((row) => [row.id, row]));
  const missing = ids.find((id) => !found.has(id));
  if (missing) throw new NotFoundException({ code: 'NOT_FOUND', params: { id: missing } });
  const rights = await describeRights(trx, ctx);
  const refused = ids.find((id) => !mayDescribe(ctx, rights, found.get(id)!));
  if (refused) throw new ForbiddenException({ code: 'FORBIDDEN', params: { id: refused } });
}
