import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import { guestAssets } from './guest-assets.js';

/** `<assetId>:<blobId>` of all friends see, in the album's order, and the bytes of the files shown. */
export async function zipFiles(
  trx: Transaction<DB>,
  albumId: string,
): Promise<{ files: string[]; bytes: number }> {
  const rows = await guestAssets(trx, albumId)
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .select(['asset.id', 'asset.blobId', 'blob.size'])
    .orderBy('asset.sortAt', 'asc')
    .orderBy('asset.id', 'asc')
    .execute();
  return {
    files: rows.map((row) => `${row.id}:${row.blobId}`),
    bytes: rows.reduce((sum, row) => sum + Number(row.size), 0),
  };
}

/** As sets. */
export const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && within(a, b);

/** Every one of `a` is in `b`. */
export const within = (a: readonly string[], b: readonly string[]): boolean => {
  const all = new Set(b);
  return a.every((file) => all.has(file));
};
