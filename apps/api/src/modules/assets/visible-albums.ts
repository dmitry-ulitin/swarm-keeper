import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';

/**
 * The albums the caller may see: the family's, and their own private ones; never a hidden one.
 * Here and not among the albums, because photos are found by the titles of these. Use inside
 * `FamilyDb.run`.
 */
export function visibleAlbums(trx: Transaction<DB>, ctx: FamilyContext) {
  return trx
    .selectFrom('album')
    .where('album.familyId', '=', ctx.familyId)
    .where('album.hiddenWithMemberAt', 'is', null)
    .where((eb) =>
      eb.or([eb('album.visibility', '=', 'family'), eb('album.authorId', '=', ctx.userId)]),
    );
}
