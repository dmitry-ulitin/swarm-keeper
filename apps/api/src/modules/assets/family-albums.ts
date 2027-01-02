import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { anyOf } from './ids.js';

/** An album of the family, and which of the photos asked about it holds. */
export interface HoldingAlbum {
  id: string;
  title: string;
  assetIds: string[];
}

/**
 * The family albums that hold these photos and videos of the caller's own, by title: those they
 * leave when made private. Ids of anything else are left out.
 */
export function familyAlbumsOf(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: readonly string[],
): Promise<HoldingAlbum[]> {
  return trx
    .selectFrom('album')
    .innerJoin('albumAsset', 'albumAsset.albumId', 'album.id')
    .innerJoin('asset', 'asset.id', 'albumAsset.assetId')
    .where('album.familyId', '=', ctx.familyId)
    .where('album.visibility', '=', 'family')
    .where('asset.id', '=', anyOf(ids))
    .where('asset.ownerId', '=', ctx.userId)
    .where('asset.kind', 'in', ['photo', 'video'])
    .where('asset.deletedAt', 'is', null)
    .select(['album.id', 'album.title'])
    .select(sql<string[]>`array_agg(asset.id order by asset.id)`.as('assetIds'))
    .groupBy('album.id')
    .orderBy('album.title')
    .orderBy('album.id')
    .execute();
}

/**
 * Takes whatever is private among `ids` out of the family albums: those hold only what the whole
 * family sees (A17). Of any kind, and from the trash too, since a document may be a photo again and
 * the trash gives back. Whoever calls it has locked the assets, so that nobody adds one meanwhile.
 */
export async function leaveFamilyAlbums(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const left = await trx
    .deleteFrom('albumAsset')
    .using('album')
    .using('asset')
    .whereRef('album.id', '=', 'albumAsset.albumId')
    .whereRef('asset.id', '=', 'albumAsset.assetId')
    .where('album.familyId', '=', ctx.familyId)
    .where('album.visibility', '=', 'family')
    .where('asset.visibility', '=', 'private')
    .where('asset.id', '=', anyOf(ids))
    .returning(['albumAsset.id', 'albumAsset.albumId', 'albumAsset.assetId'])
    .execute();
  if (left.length === 0) return;
  const { familyId } = ctx;
  await trx
    .insertInto('tombstone')
    .values(left.map(({ id }) => ({ familyId, entityType: 'album_asset', entityId: id })))
    .execute();
  const byAlbum = new Map<string, string[]>();
  for (const { albumId, assetId } of left) {
    byAlbum.set(albumId, [...(byAlbum.get(albumId) ?? []), assetId]);
  }
  // In one order, as two who hide photos of the same albums would else wait for each other.
  for (const [albumId, assetIds] of [...byAlbum].sort(([a], [b]) => (a < b ? -1 : 1))) {
    await trx
      .updateTable('album')
      .set((eb) => ({
        coverAssetId: eb
          .case()
          .when('coverAssetId', '=', anyOf(assetIds))
          .then(null)
          .else(eb.ref('coverAssetId'))
          .end(),
        updatedAt: new Date(),
      }))
      .where('id', '=', albumId)
      .execute();
    await recordAuditEvent(trx, {
      ...{ familyId, actorId: ctx.userId, action: 'album.remove' },
      ...{ targetType: 'album', targetId: albumId, params: { assetIds } },
    });
  }
}
