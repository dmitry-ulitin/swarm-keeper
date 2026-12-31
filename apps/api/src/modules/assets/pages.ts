import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import { anyOf } from './ids.js';
import type { Visibility } from './visibility.js';

/** The most pages a document has: as many as are read for search. */
export const MAX_PAGES = 100;

/** What a page was before it became one, and is again when it is taken out. */
export interface PageBefore {
  kind: 'photo' | 'document';
  visibility: Visibility;
}

/**
 * Locks an asset, and before it the document whose page it is: everyone who changes pages locks in
 * this order. Answers that document's id; null when the asset is gone.
 */
export async function lockWithDocument(
  trx: Transaction<DB>,
  assetId: string,
): Promise<{ documentId: string | null } | null> {
  const lock = (id: string) =>
    trx.selectFrom('asset').select('pageOf').where('id', '=', id).forUpdate().executeTakeFirst();
  const seen = await trx
    .selectFrom('asset')
    .select('pageOf')
    .where('id', '=', assetId)
    .executeTakeFirst();
  if (seen?.pageOf) await lock(seen.pageOf);
  const asset = await lock(assetId);
  if (!asset) return null;
  // Joined to a document while it was waited for. The wrong way round: should another wait for this
  // page with the document locked, PostgreSQL ends one of the two, and it is tried again.
  if (asset.pageOf && asset.pageOf !== seen?.pageOf) await lock(asset.pageOf);
  return { documentId: asset.pageOf };
}

/** These assets and the pages of those that are documents made of pages. Locks nothing. */
export async function withPages(trx: Transaction<DB>, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const pages = await trx
    .selectFrom('asset')
    .select('id')
    .where('pageOf', '=', anyOf(ids))
    .execute();
  return [...ids, ...pages.map((page) => page.id)];
}
