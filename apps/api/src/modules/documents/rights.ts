import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { memberCan } from '../identity/index.js';

/** The caller's rights over documents and people, from their family role. */
export interface DocumentRights {
  /** Describe family documents, add and rename people (member and up). */
  create: boolean;
  /** Describe their own documents. */
  updateOwn: boolean;
  /** Delete people (owners and admins). */
  manage: boolean;
}

export async function documentRights(
  trx: Transaction<DB>,
  ctx: FamilyContext,
): Promise<DocumentRights> {
  const can = (action: string) => memberCan(trx, ctx.familyId, ctx.userId, 'asset', action);
  return {
    create: await can('create'),
    updateOwn: await can('update'),
    manage: await can('manage'),
  };
}

/**
 * Title, date, tags and people: the owner of their own document; anyone who uploads on a family
 * one. A private document is visible to its owner alone, so only they ever get here for it.
 */
export function mayEditDocument(
  ctx: FamilyContext,
  rights: DocumentRights,
  asset: { ownerId: string | null; visibility: string },
): boolean {
  if (asset.ownerId === ctx.userId) return rights.updateOwn;
  return asset.visibility === 'family' && rights.create;
}
