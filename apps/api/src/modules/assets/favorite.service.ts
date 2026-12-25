import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { parseIds } from './trash/ids-input.js';
import { visibleAssets } from './visibility.js';

export interface FavoriteResult {
  /** The photos and videos whose star changed; ones that had it that way are left out. */
  changed: string[];
}

/** `{ ids, favorite }`: 1 to 500 asset ids, and whether they are favorites. */
export function parseFavoriteInput(body: unknown): { ids: string[]; favorite: boolean } {
  const ids = parseIds(body);
  const { favorite } = body as { favorite?: unknown };
  if (typeof favorite !== 'boolean') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'favorite' } });
  }
  return { ids, favorite };
}

/** Each member's own favorites. What someone likes is theirs alone: no audit event tells of it. */
@Injectable()
export class FavoriteService {
  constructor(private readonly familyDb: FamilyDb) {}

  /**
   * Marks photos and videos the caller sees, or takes the marks off. All or nothing: an id they
   * do not see, a deleted one or a document is NOT_FOUND.
   */
  async set(ctx: FamilyContext, ids: string[], favorite: boolean): Promise<FavoriteResult> {
    const { familyId, userId } = ctx;
    return this.familyDb.run(ctx, async (trx) => {
      const seen = await visibleAssets(trx, ctx)
        .where('asset.familyId', '=', familyId)
        .where('asset.kind', 'in', ['photo', 'video'])
        .where('asset.id', 'in', ids)
        .select('asset.id')
        .execute();
      const known = new Set(seen.map((row) => row.id));
      const missing = ids.find((id) => !known.has(id));
      if (missing) throw new NotFoundException({ code: 'NOT_FOUND', params: { id: missing } });

      const now = new Date();
      // In one order whatever the request's: two requests about the same photos never deadlock.
      const sorted = [...ids].sort();
      const rows = favorite
        ? await trx
            .insertInto('favorite')
            .values(
              sorted.map((assetId) => ({
                familyId,
                userId,
                assetId,
                marked: true,
                updatedAt: now,
              })),
            )
            .onConflict((conflict) =>
              conflict
                .columns(['userId', 'assetId'])
                .doUpdateSet({ marked: true, updatedAt: now })
                .where('favorite.marked', '=', false),
            )
            .returning('assetId')
            .execute()
        : await trx
            .updateTable('favorite')
            .set({ marked: false, updatedAt: now })
            .where('userId', '=', userId)
            .where('assetId', 'in', sorted)
            .where('marked', '=', true)
            .returning('assetId')
            .execute();
      const changed = new Set(rows.map((row) => row.assetId));
      return { changed: ids.filter((id) => changed.has(id)) };
    });
  }
}
