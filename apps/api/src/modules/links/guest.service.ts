import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { DATABASE, type DB, type Database, FamilyDb } from '../../database/index.js';
import {
  type AssetQuery,
  type DerivativeKind,
  LOCAL_TEXT,
  derivativeUrl,
  encodeCursor,
  isUuid,
  parseCursor,
  parseLimit,
  shownFileUrl,
  videoState,
  videoUrl,
} from '../assets/index.js';
import { EXPORT_MAX_BYTES, EXPORT_MAX_ITEMS } from '../exports/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { findLink, guestContext } from './find-link.js';
import { guestAssets } from './guest-assets.js';

/** The album as friends see it. */
export interface GuestAlbum {
  title: string;
  count: number;
  /** The first and last day of capture, `YYYY-MM-DD`; items without one are left out. */
  firstDay: string | null;
  lastDay: string | null;
  /** The chosen one if friends see it, else the first added of those they see. */
  cover: { id: string; pictureVersion: number } | null;
  /** Too large to download as one ZIP. */
  tooLarge: boolean;
}

export interface GuestItem {
  id: string;
  kind: 'photo' | 'video';
  status: 'processing' | 'ready' | 'failed';
  /** Of the file shown: whether a browser can show it at full size. */
  mime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  takenAt: { local: string; offset: number | null } | null;
  pictureVersion: number;
  video: { status: 'processing' | 'ready' | 'failed' } | null;
}

export interface GuestPage {
  items: GuestItem[];
  nextCursor: string | null;
}

export interface GuestView {
  item: GuestItem;
  /** The one before, in the album's order (older). */
  previous: string | null;
  next: string | null;
}

/** An album whose link is open, inside the transaction of one guest request. */
export interface Shared {
  trx: Transaction<DB>;
  familyId: string;
  linkId: string;
  album: { id: string; title: string; coverAssetId: string | null };
}

/** The only 404 about a link or an item: it tells nothing of why. */
export const notFound = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });

/**
 * What somebody who knows the secret of a link reads. Nobody is asked who they are: what is
 * shown comes from `guestAssets` alone.
 */
@Injectable()
export class GuestService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  album(secret: string): Promise<GuestAlbum> {
    return this.shared(secret, async ({ trx, album }) => {
      const totals = await guestAssets(trx, album.id)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select([
          sql<number>`count(*)::int`.as('count'),
          sql<string>`coalesce(sum(blob.size), 0)`.as('bytes'),
          sql<string | null>`to_char(min(asset.taken_at_local), 'YYYY-MM-DD')`.as('firstDay'),
          sql<string | null>`to_char(max(asset.taken_at_local), 'YYYY-MM-DD')`.as('lastDay'),
        ])
        .executeTakeFirstOrThrow();
      const cover = await guestAssets(trx, album.id)
        .innerJoin('albumAsset', (join) =>
          join.onRef('albumAsset.assetId', '=', 'asset.id').on('albumAsset.albumId', '=', album.id),
        )
        .select(['asset.id', 'asset.pictureVersion'])
        .orderBy(sql`asset.id is not distinct from ${album.coverAssetId}::uuid`, 'desc')
        .orderBy('albumAsset.addedAt')
        .orderBy('albumAsset.id')
        .limit(1)
        .executeTakeFirst();
      return {
        title: album.title,
        count: totals.count,
        firstDay: totals.firstDay,
        lastDay: totals.lastDay,
        cover: cover ?? null,
        tooLarge: totals.count > EXPORT_MAX_ITEMS || Number(totals.bytes) > EXPORT_MAX_BYTES,
      };
    });
  }

  /** Oldest first, `(sort_at, id)` ascending, in the album's cursor pages. */
  items(secret: string, query: { cursor?: unknown; limit?: unknown }): Promise<GuestPage> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);
    return this.shared(secret, async ({ trx, familyId, album }) => {
      let q = itemRows(guestAssets(trx, album.id)).where('asset.familyId', '=', familyId);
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
      return {
        items: rows.slice(0, limit).map(toGuestItem),
        nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]!) : null,
      };
    });
  }

  /** One item and those either side of it, in the album's order, among those friends see. */
  item(secret: string, assetId: string): Promise<GuestView> {
    return this.shared(secret, async ({ trx, album }) => {
      if (!isUuid(assetId)) throw notFound();
      const row = await itemRows(guestAssets(trx, album.id))
        .where('asset.id', '=', assetId)
        .executeTakeFirst();
      if (!row) throw notFound();
      const key = sql`(${row.sortAt}::timestamp, ${row.id}::uuid)`;
      const previous = await guestAssets(trx, album.id)
        .where(sql<boolean>`(asset.sort_at, asset.id) < ${key}`)
        .orderBy('asset.sortAt', 'desc')
        .orderBy('asset.id', 'desc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      const next = await guestAssets(trx, album.id)
        .where(sql<boolean>`(asset.sort_at, asset.id) > ${key}`)
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .select('asset.id')
        .limit(1)
        .executeTakeFirst();
      return { item: toGuestItem(row), previous: previous?.id ?? null, next: next?.id ?? null };
    });
  }

  picture(secret: string, assetId: string, kind: DerivativeKind): Promise<string> {
    return this.one(secret, assetId, (q) => derivativeUrl(this.storage, q, kind));
  }

  video(secret: string, assetId: string): Promise<string> {
    return this.one(secret, assetId, (q) => videoUrl(this.storage, q));
  }

  file(secret: string, assetId: string): Promise<string> {
    return this.one(secret, assetId, (q) => shownFileUrl(this.storage, q));
  }

  /** `fn` over the one item friends see under this link. */
  private one<T>(secret: string, assetId: string, fn: (q: AssetQuery) => Promise<T>): Promise<T> {
    return this.shared(secret, ({ trx, album }) => {
      if (!isUuid(assetId)) throw notFound();
      return fn(guestAssets(trx, album.id).where('asset.id', '=', assetId));
    });
  }

  /**
   * `fn` in the family of the link known by `secret`. The link is read again there, with its
   * album: one closed or replaced meanwhile, or of a hidden album, shows nothing. Its row stays
   * locked to the end, so whatever closes it waits: an album made private in between would else
   * show by the rule of a private one. Readers share the lock; who is to change something of the
   * link takes it `forUpdate` at once, as two who share it could never both raise it.
   */
  async shared<T>(
    secret: string,
    fn: (shared: Shared) => Promise<T>,
    { forUpdate = false }: { forUpdate?: boolean } = {},
  ): Promise<T> {
    const link = await findLink(this.db, secret);
    if (!link) throw notFound();
    return this.familyDb.run(guestContext(link), async (trx) => {
      const query = trx
        .selectFrom('albumLink')
        .innerJoin('album', 'album.id', 'albumLink.albumId')
        .select(['album.id', 'album.title', 'album.coverAssetId'])
        .where('albumLink.id', '=', link.id)
        .where('album.hiddenWithMemberAt', 'is', null);
      const album = await (
        forUpdate ? query.forUpdate('albumLink') : query.forShare('albumLink')
      ).executeTakeFirst();
      if (!album) throw notFound();
      return fn({ trx, familyId: link.familyId, linkId: link.id, album });
    });
  }
}

/** What an item is made of, and `sortAt` for the order; that one stays here. */
const itemRows = (q: AssetQuery) =>
  q
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .leftJoin('blobDerivative', (join) =>
      join
        .onRef('blobDerivative.blobId', '=', 'asset.blobId')
        .on('blobDerivative.kind', '=', 'video_720'),
    )
    .select([
      'asset.id',
      'asset.kind',
      'asset.status',
      'asset.takenAtOffset',
      'asset.pictureVersion',
      'blob.mime',
      'blob.width',
      'blob.height',
      'blob.durationMs',
      'blob.videoError',
      'blobDerivative.id as rendition',
      sql<string | null>`to_char(asset.taken_at_local, ${LOCAL_TEXT})`.as('takenAtLocal'),
      sql<string>`to_char(asset.sort_at, ${LOCAL_TEXT})`.as('sortAt'),
    ]);

type Row = Awaited<ReturnType<ReturnType<typeof itemRows>['executeTakeFirstOrThrow']>>;

/** Field by field: what friends are told is this list and nothing else. */
const toGuestItem = (row: Row): GuestItem => ({
  id: row.id,
  kind: row.kind as GuestItem['kind'],
  status: row.status as GuestItem['status'],
  mime: row.mime,
  width: row.width,
  height: row.height,
  durationMs: row.durationMs,
  takenAt: row.takenAtLocal ? { local: row.takenAtLocal, offset: row.takenAtOffset } : null,
  pictureVersion: row.pictureVersion,
  video: row.kind === 'video' ? { status: videoState(row) } : null,
});
