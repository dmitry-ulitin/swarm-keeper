import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  LOCAL_TEXT,
  type TimelineItem,
  isUuid,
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
import { JobsService } from '../jobs/index.js';
import { albumRights, mayAdd, mayRemove } from './album-rights.js';
import { AlbumsService, audit, findVisible, privatePhotos } from './albums.service.js';

export interface AlbumItem extends TimelineItem {
  /** Whether the caller may take it out of the album. */
  canRemove: boolean;
}

export interface AlbumPage {
  items: AlbumItem[];
  nextCursor: string | null;
}

export interface AlbumNeighbors {
  /** The one before, in the album's order (older). */
  previous: string | null;
  /** The one after (newer). */
  next: string | null;
  canRemove: boolean;
  isCover: boolean;
}

export interface AddResult {
  added: number;
  alreadyThere: number;
  /** The caller's own private photos that became the family's on the way in. */
  shared: string[];
}

const missing = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });
const notFound = (id: string) => new NotFoundException({ code: 'NOT_FOUND', params: { id } });

/** What is in an album, as the caller may see it; adding and taking out photos. */
@Injectable()
export class AlbumAssetsService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly albums: AlbumsService,
    private readonly jobs: JobsService,
  ) {}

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
   * The photos either side of one, in the album's order, among those the caller sees; for a
   * viewer opened from a link. A photo not in the album or not seen is NOT_FOUND.
   */
  neighbors(ctx: FamilyContext, albumId: string, assetId: string): Promise<AlbumNeighbors> {
    return this.familyDb.run(ctx, async (trx) => {
      const album = await findVisible(trx, ctx, albumId);
      if (!isUuid(assetId)) throw missing();
      const listed = () =>
        visibleAssets(trx, ctx)
          .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
          .where('albumAsset.albumId', '=', album.id)
          .where('asset.kind', 'in', ['photo', 'video']);
      const anchor = await listed()
        .where('asset.id', '=', assetId)
        .select([
          'albumAsset.addedBy',
          sql<string>`to_char(asset.sort_at, ${LOCAL_TEXT})`.as('sortAt'),
        ])
        .executeTakeFirst();
      if (!anchor) throw missing();
      const key = sql`(${anchor.sortAt}::timestamp, ${assetId}::uuid)`;
      const previous = await listed()
        .where(sql<boolean>`(asset.sort_at, asset.id) < ${key}`)
        .orderBy('asset.sortAt', 'desc')
        .orderBy('asset.id', 'desc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      const next = await listed()
        .where(sql<boolean>`(asset.sort_at, asset.id) > ${key}`)
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      const cover = await this.albums.read(trx, ctx, album.id);
      return {
        previous: previous?.id ?? null,
        next: next?.id ?? null,
        canRemove: mayRemove(await albumRights(trx, ctx), ctx, album, anchor.addedBy),
        isCover: cover.coverAssetId === assetId,
      };
    });
  }

  /**
   * All or nothing: every id must be a photo or video the caller sees. A family album holds only
   * what the family sees: the caller's own private ones are PRIVATE_PHOTOS, unless with `share`
   * they become the family's in the same transaction.
   */
  add(ctx: FamilyContext, albumId: string, ids: string[], share: boolean): Promise<AddResult> {
    const work = async (trx: Transaction<DB>) => {
      const album = await findVisible(trx, ctx, albumId, { forUpdate: true });
      if (!mayAdd(await albumRights(trx, ctx), ctx, album)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: {} });
      }
      const rows = await visibleAssets(trx, ctx)
        .where('asset.familyId', '=', ctx.familyId)
        .where('asset.kind', 'in', ['photo', 'video'])
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
        // Locked: one being hidden meanwhile would else be added as the family's.
        .orderBy('asset.id')
        .forUpdate()
        .execute();
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) if (!found.has(id)) throw notFound(id);
      let shared: string[] = [];
      if (album.visibility === 'family') {
        const own = ids.filter((id) => {
          const row = found.get(id)!;
          return row.ownerId === ctx.userId && row.visibility === 'private';
        });
        if (own.length > 0 && !share) throw privatePhotos(own.length);
        if (own.length > 0) shared = await setVisibilityIn(trx, ctx, own, 'family', this.jobs);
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
    };
    // Whoever hides photos locks them before the album.
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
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
