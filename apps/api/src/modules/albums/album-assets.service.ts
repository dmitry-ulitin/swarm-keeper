import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import {
  type TimelineItem,
  deleteRights,
  encodeCursor,
  mayChangeVisibility,
  mayDelete,
  parseCursor,
  parseLimit,
  setVisibilityIn,
  timelineItems,
  toItem,
  visibleAssets,
} from '../assets/index.js';
import { albumRights, mayAdd, mayRemove } from './album-rights.js';
import { audit, findVisible } from './albums.service.js';

export interface AlbumItem extends TimelineItem {
  /** Whether the caller may take it out of the album. */
  canRemove: boolean;
}

export interface AlbumPage {
  items: AlbumItem[];
  nextCursor: string | null;
}

export interface AddResult {
  added: number;
  alreadyThere: number;
  /** The caller's own private photos that became the family's on the way in. */
  shared: string[];
}

const notFound = (id: string) => new NotFoundException({ code: 'NOT_FOUND', params: { id } });

/** What is in an album, as the caller may see it; adding and taking out photos. */
@Injectable()
export class AlbumAssetsService {
  constructor(private readonly familyDb: FamilyDb) {}

  /** Oldest first, `(sort_at, id)` ascending, in cursor pages like the timeline's. */
  page(
    ctx: FamilyContext,
    albumId: string,
    query: { cursor?: unknown; limit?: unknown },
  ): Promise<AlbumPage> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);
    return this.familyDb.run(ctx, async (trx) => {
      const album = await findVisible(trx, ctx, albumId);
      const albumR = await albumRights(trx, ctx);
      const deleteR = await deleteRights(trx, ctx);
      let q = timelineItems(trx, ctx)
        .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
        .select('albumAsset.addedBy')
        .where('albumAsset.albumId', '=', album.id)
        .where('asset.familyId', '=', ctx.familyId);
      if (cursor) {
        q = q.where(
          sql<boolean>`(asset.sort_at, asset.id) > (${cursor.sortAt}::timestamp, ${cursor.id}::uuid)`,
        );
      }
      const rows = await q
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .limit(limit + 1)
        .execute();
      const items = rows.slice(0, limit).map((row) => ({
        ...toItem(row, mayDelete(deleteR, ctx, row), mayChangeVisibility(ctx, row)),
        canRemove: mayRemove(albumR, ctx, album, row.addedBy),
      }));
      return {
        items,
        nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]!) : null,
      };
    });
  }

  /**
   * All or nothing: every id must be a photo or video the caller sees. With `share`, on a family
   * album, the caller's own private ones become the family's in the same transaction.
   */
  add(ctx: FamilyContext, albumId: string, ids: string[], share: boolean): Promise<AddResult> {
    return this.familyDb.run(ctx, async (trx) => {
      const album = await findVisible(trx, ctx, albumId, { forUpdate: true });
      if (!mayAdd(await albumRights(trx, ctx), ctx, album)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: {} });
      }
      const rows = await visibleAssets(trx, ctx)
        .where('asset.familyId', '=', ctx.familyId)
        .where('asset.kind', 'in', ['photo', 'video'])
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
        .execute();
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) if (!found.has(id)) throw notFound(id);
      let shared: string[] = [];
      if (share && album.visibility === 'family') {
        const own = ids.filter((id) => {
          const row = found.get(id)!;
          return row.ownerId === ctx.userId && row.visibility === 'private';
        });
        if (own.length > 0) shared = await setVisibilityIn(trx, ctx, own, 'family');
      }
      const inserted = await trx
        .insertInto('albumAsset')
        .values(
          ids.map((assetId) => ({
            familyId: ctx.familyId,
            albumId: album.id,
            assetId,
            addedBy: ctx.userId,
          })),
        )
        .onConflict((oc) => oc.columns(['albumId', 'assetId']).doNothing())
        .returning('id')
        .execute();
      if (inserted.length > 0) {
        await trx
          .updateTable('album')
          .set({ updatedAt: new Date() })
          .where('id', '=', album.id)
          .execute();
      }
      await audit(trx, ctx, album.id, 'album.add', { assetIds: ids, shared });
      return { added: inserted.length, alreadyThere: ids.length - inserted.length, shared };
    });
  }

  /**
   * All or nothing: an id not in the album (or not seen by the caller) is NOT_FOUND, one the
   * caller may not take out is FORBIDDEN. Each removed link leaves a tombstone.
   */
  remove(ctx: FamilyContext, albumId: string, ids: string[]): Promise<{ removed: string[] }> {
    return this.familyDb.run(ctx, async (trx) => {
      const album = await findVisible(trx, ctx, albumId, { forUpdate: true });
      const rights = await albumRights(trx, ctx);
      const links = await visibleAssets(trx, ctx)
        .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
        .where('albumAsset.albumId', '=', album.id)
        .where('asset.id', 'in', ids)
        .select(['albumAsset.id', 'albumAsset.assetId', 'albumAsset.addedBy'])
        .execute();
      const byAsset = new Map(links.map((l) => [l.assetId, l]));
      for (const id of ids) {
        const link = byAsset.get(id);
        if (!link) throw notFound(id);
        if (!mayRemove(rights, ctx, album, link.addedBy)) {
          throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
        }
      }
      const linkIds = links.map((l) => l.id);
      await trx.deleteFrom('albumAsset').where('id', 'in', linkIds).execute();
      await trx
        .insertInto('tombstone')
        .values(
          linkIds.map((entityId) => ({
            familyId: ctx.familyId,
            entityType: 'album_asset',
            entityId,
          })),
        )
        .execute();
      const cover =
        album.coverAssetId && ids.includes(album.coverAssetId) ? { coverAssetId: null } : {};
      await trx
        .updateTable('album')
        .set({ ...cover, updatedAt: new Date() })
        .where('id', '=', album.id)
        .execute();
      await audit(trx, ctx, album.id, 'album.remove', { assetIds: ids });
      return { removed: ids };
    });
  }
}
