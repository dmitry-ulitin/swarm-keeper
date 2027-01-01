import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import type { visibleWithPages } from '../assets/index.js';

/**
 * The assets friends see in this album, and the only rule of it: photos and videos that are not
 * deleted; of a family album what the whole family sees, of a private one what is its author's
 * own; nothing of a hidden album. It asks nobody who they are. Use inside `FamilyDb.run`.
 */
export function guestAssets(
  trx: Transaction<DB>,
  albumId: string,
): ReturnType<typeof visibleWithPages> {
  return trx
    .selectFrom('asset')
    .where('asset.deletedAt', 'is', null)
    .where('asset.pageOf', 'is', null)
    .where('asset.kind', 'in', ['photo', 'video'])
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('albumAsset')
          .innerJoin('album', 'album.id', 'albumAsset.albumId')
          .select('albumAsset.id')
          .whereRef('albumAsset.assetId', '=', 'asset.id')
          .where('album.id', '=', albumId)
          .whereRef('album.familyId', '=', 'asset.familyId')
          .where('album.hiddenWithMemberAt', 'is', null)
          .where((album) =>
            album.or([
              album.and([
                album('album.visibility', '=', 'family'),
                album('asset.visibility', '=', 'family'),
              ]),
              album.and([
                album('album.visibility', '=', 'private'),
                album('asset.ownerId', '=', album.ref('album.authorId')),
              ]),
            ]),
          ),
      ),
    );
}
