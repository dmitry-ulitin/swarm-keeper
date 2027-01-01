import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Expression, type Transaction, expressionBuilder, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  type Visibility,
  isUuid,
  leaveFamilyAlbums,
  setVisibilityIn,
  visibleAlbums,
  visibleAssets,
} from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { dropAlbumLinks } from '../identity/index.js';
import { JobsService } from '../jobs/index.js';
import type { AlbumInput, AlbumPatch } from './album-input.js';
import {
  type AlbumRights,
  albumRights,
  mayAdd,
  mayChangeAlbumVisibility,
  mayCloseLink,
  mayDeleteAlbum,
  mayEdit,
  mayOpenLink,
} from './album-rights.js';

/** An album as one caller sees it: count and cover leave out what they may not see. */
export interface Album {
  id: string;
  title: string;
  visibility: Visibility;
  authorId: string | null;
  coverAssetId: string | null;
  /** The version of the cover's picture; 0 without one. */
  coverPictureVersion: number;
  count: number;
  ownPrivateCount: number;
  createdAt: string;
  canEdit: boolean;
  canDelete: boolean;
  canAdd: boolean;
  canChangeVisibility: boolean;
  /** Friends see it by a link. */
  linkOpen: boolean;
  canOpenLink: boolean;
  canCloseLink: boolean;
}

export interface AlbumRow {
  id: string;
  authorId: string | null;
  title: string;
  visibility: string;
  coverAssetId: string | null;
}

export const albumNotFound = () => new NotFoundException({ code: 'ALBUM_NOT_FOUND', params: {} });
const forbidden = () => new ForbiddenException({ code: 'FORBIDDEN', params: {} });
/** So many of the caller's own photos would have to be shown to the family first. */
export const privatePhotos = (count: number) =>
  new ConflictException({ code: 'PRIVATE_PHOTOS', params: { count } });

/** `a` is an asset the caller may see in a list: live, a photo or video, theirs or the family's. */
const seen = (me: string) =>
  sql`a.deleted_at is null and a.kind in ('photo', 'video')
    and (a.owner_id = ${me}::uuid or a.visibility = 'family')`;

/** Albums of the family, created, changed and deleted, each as the caller may see it. */
@Injectable()
export class AlbumsService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  list(ctx: FamilyContext): Promise<{ albums: Album[] }> {
    return this.familyDb.run(ctx, async (trx) => {
      const rights = await albumRights(trx, ctx);
      const rows = await this.summaries(trx, ctx)
        .orderBy('album.createdAt', 'desc')
        .orderBy('album.id', 'desc')
        .execute();
      return { albums: rows.map((row) => toAlbum(row, rights, ctx)) };
    });
  }

  get(ctx: FamilyContext, id: string): Promise<Album> {
    return this.familyDb.run(ctx, async (trx) => {
      await findVisible(trx, ctx, id);
      return this.read(trx, ctx, id);
    });
  }

  create(ctx: FamilyContext, input: AlbumInput): Promise<Album> {
    return this.familyDb.run(ctx, async (trx) => {
      const rights = await albumRights(trx, ctx);
      if (!rights.create) throw forbidden();
      const { id } = await trx
        .insertInto('album')
        .values({
          familyId: ctx.familyId,
          authorId: ctx.userId,
          title: input.title,
          visibility: input.visibility,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await audit(trx, ctx, id, 'album.create', { visibility: input.visibility });
      return this.read(trx, ctx, id);
    });
  }

  update(ctx: FamilyContext, id: string, patch: AlbumPatch): Promise<Album> {
    const work = async (trx: Transaction<DB>) => {
      const album = await findVisible(trx, ctx, id, { forUpdate: true });
      const rights = await albumRights(trx, ctx);
      const changes: { title?: string } = {};
      if (patch.title !== undefined) {
        if (!mayEdit(rights, ctx, album)) throw forbidden();
        if (patch.title !== album.title) {
          changes.title = patch.title;
          await audit(trx, ctx, id, 'album.rename', { from: album.title, to: patch.title });
        }
      }
      if (patch.visibility !== undefined) {
        if (!mayChangeAlbumVisibility(rights, ctx, album)) throw forbidden();
        if (patch.visibility !== album.visibility) {
          if (patch.visibility === 'private') {
            await refuseOthersPhotos(trx, ctx, id);
            await makeAlbumPrivate(trx, ctx, id);
          } else {
            await makeAlbumFamily(trx, ctx, id, patch.share, this.jobs);
          }
        }
      }
      if (patch.coverAssetId !== undefined) {
        if (!mayEdit(rights, ctx, album)) throw forbidden();
        const inside = await visibleAssets(trx, ctx)
          .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
          .where('albumAsset.albumId', '=', id)
          .where('asset.id', '=', patch.coverAssetId)
          .where('asset.kind', 'in', ['photo', 'video'])
          .select('asset.id')
          .executeTakeFirst();
        if (!inside) {
          throw new BadRequestException({
            code: 'INVALID_REQUEST',
            params: { field: 'coverAssetId' },
          });
        }
        if (patch.coverAssetId !== album.coverAssetId) {
          await trx
            .updateTable('album')
            .set({ coverAssetId: patch.coverAssetId, updatedAt: new Date() })
            .where('id', '=', id)
            .execute();
          await audit(trx, ctx, id, 'album.cover', { assetId: patch.coverAssetId });
        }
      }
      if (Object.keys(changes).length > 0) {
        await trx
          .updateTable('album')
          .set({ ...changes, updatedAt: new Date() })
          .where('id', '=', id)
          .execute();
      }
      return this.read(trx, ctx, id);
    };
    // Whoever hides photos locks them before the album.
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
  }

  remove(ctx: FamilyContext, id: string): Promise<void> {
    return this.familyDb.run(ctx, async (trx) => {
      const album = await findVisible(trx, ctx, id, { forUpdate: true });
      const rights = await albumRights(trx, ctx);
      if (!mayDeleteAlbum(rights, ctx, album)) throw forbidden();
      // The link would go with the row, but the keys of its ZIPs would be lost.
      await dropAlbumLinks(trx, ctx.familyId, [id]);
      await trx.deleteFrom('album').where('id', '=', id).execute();
      await trx
        .insertInto('tombstone')
        .values({ familyId: ctx.familyId, entityType: 'album', entityId: id })
        .execute();
      await audit(trx, ctx, id, 'album.delete');
    });
  }

  /** One album as the caller sees it, inside a transaction that already checked it. */
  async read(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<Album> {
    const rights = await albumRights(trx, ctx);
    const row = await this.summaries(trx, ctx).where('album.id', '=', id).executeTakeFirstOrThrow();
    return toAlbum(row, rights, ctx);
  }

  /** The visible albums with the caller's count, own private count and cover, in one query. */
  private summaries(trx: Transaction<DB>, ctx: FamilyContext) {
    const me = ctx.userId;
    const links = sql`album_asset aa join asset a on a.id = aa.asset_id where aa.album_id = album.id`;
    const cover = sql<string | null>`coalesce(
      (select a.id from asset a where a.id = album.cover_asset_id and ${seen(me)}),
      (select a.id from ${links} and ${seen(me)} order by aa.added_at, aa.id limit 1)
    )`;
    return visibleAlbums(trx, ctx).select([
      'album.id',
      'album.title',
      'album.visibility',
      'album.authorId',
      'album.createdAt',
      sql<number>`(select count(*)::int from ${links} and ${seen(me)})`.as('count'),
      sql<number>`(select count(*)::int from ${links} and a.deleted_at is null
        and a.kind in ('photo', 'video') and a.owner_id = ${me}::uuid
        and a.visibility = 'private')`.as('ownPrivateCount'),
      cover.as('coverAssetId'),
      sql<boolean>`exists (select 1 from album_link l where l.album_id = album.id)`.as('linkOpen'),
      sql<number>`coalesce((select shown.picture_version from asset shown
        where shown.id = ${cover}), 0)`.as('coverPictureVersion'),
    ]);
  }
}

/** An album the caller may see, else ALBUM_NOT_FOUND; `forUpdate` locks its row. */
export async function findVisible(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
  { forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<AlbumRow> {
  if (!isUuid(id)) throw albumNotFound();
  const query = visibleAlbums(trx, ctx)
    .select(['album.id', 'album.authorId', 'album.title', 'album.visibility', 'album.coverAssetId'])
    .where('album.id', '=', id);
  const row = await (forUpdate ? query.forUpdate() : query).executeTakeFirst();
  if (!row) throw albumNotFound();
  return row;
}

/**
 * A family album, its row locked by the caller, becomes private: the only way it may. The link for
 * friends is closed with it: they saw what the family sees, and by the rule of a private album they
 * would see the author's private photos too, which nobody has agreed to. Returns whether there was
 * one.
 */
export async function makeAlbumPrivate(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
): Promise<boolean> {
  await trx
    .updateTable('album')
    .set({ visibility: 'private', updatedAt: new Date() })
    .where('id', '=', albumId)
    .execute();
  await audit(trx, ctx, albumId, 'album.visibility', { from: 'family', to: 'private' });
  const closed = await dropAlbumLinks(trx, ctx.familyId, [albumId]);
  if (closed.length > 0) await audit(trx, ctx, albumId, 'album.link-close');
  return closed.length > 0;
}

export function audit(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
  action: string,
  params?: Record<string, unknown>,
): Promise<void> {
  return recordAuditEvent(trx, {
    familyId: ctx.familyId,
    actorId: ctx.userId,
    action,
    targetType: 'album',
    targetId: albumId,
    ...(params && { params }),
  });
}

/** The links in an album that somebody else added. */
export function othersPhotos(ctx: FamilyContext, albumId: Expression<string>) {
  return expressionBuilder<DB, never>()
    .selectFrom('albumAsset')
    .select('albumAsset.id')
    .where('albumAsset.albumId', '=', albumId)
    .where((eb) =>
      eb.or([eb('albumAsset.addedBy', 'is', null), eb('albumAsset.addedBy', '!=', ctx.userId)]),
    );
}

/** A family album others added to stays the family's: making it private would take their work. */
async function refuseOthersPhotos(trx: Transaction<DB>, ctx: FamilyContext, albumId: string) {
  const others = await trx
    .selectNoFrom((eb) => eb.exists(othersPhotos(ctx, eb.val(albumId))).as('any'))
    .executeTakeFirstOrThrow();
  if (others.any) throw new ConflictException({ code: 'ALBUM_HAS_OTHERS_PHOTOS', params: {} });
}

/**
 * A private album, its row locked by the caller, becomes the family's. It holds only what the family
 * sees from then on: the caller's own private photos are shown with `share`, else refused; what the
 * caller sees in no list (relatives' photos hidden since, documents, the trash) leaves it silently.
 */
async function makeAlbumFamily(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
  share: boolean,
  jobs: JobsService,
): Promise<void> {
  // All of them, whatever they are now: one being hidden meanwhile would be taken for the family's.
  const inside = await trx
    .selectFrom('asset')
    .select(['id', 'ownerId', 'visibility', 'kind', 'deletedAt'])
    .where('id', 'in', (eb) =>
      eb.selectFrom('albumAsset').select('assetId').where('albumId', '=', albumId),
    )
    .orderBy('id')
    .forUpdate()
    .execute();
  const own = inside
    .filter((a) => a.ownerId === ctx.userId && a.visibility === 'private')
    .filter((a) => a.deletedAt === null && (a.kind === 'photo' || a.kind === 'video'))
    .map((a) => a.id);
  if (own.length > 0) {
    if (!share) throw privatePhotos(own.length);
    await setVisibilityIn(trx, ctx, own, 'family', jobs);
  }
  await trx
    .updateTable('album')
    .set({ visibility: 'family', updatedAt: new Date() })
    .where('id', '=', albumId)
    .execute();
  await audit(trx, ctx, albumId, 'album.visibility', { from: 'private', to: 'family' });
  await leaveFamilyAlbums(
    trx,
    ctx,
    inside.map((a) => a.id),
  );
}

function toAlbum(
  row: AlbumRow & {
    createdAt: Date;
    count: number;
    ownPrivateCount: number;
    coverPictureVersion: number;
    linkOpen: boolean;
  },
  rights: AlbumRights,
  ctx: FamilyContext,
): Album {
  return {
    id: row.id,
    title: row.title,
    visibility: row.visibility as Visibility,
    authorId: row.authorId,
    coverAssetId: row.coverAssetId,
    coverPictureVersion: row.coverPictureVersion,
    count: row.count,
    ownPrivateCount: row.ownPrivateCount,
    createdAt: row.createdAt.toISOString(),
    canEdit: mayEdit(rights, ctx, row),
    canDelete: mayDeleteAlbum(rights, ctx, row),
    canAdd: mayAdd(rights, ctx, row),
    canChangeVisibility: mayChangeAlbumVisibility(rights, ctx, row),
    linkOpen: row.linkOpen,
    canOpenLink: mayOpenLink(rights, ctx, row),
    canCloseLink: mayCloseLink(rights, ctx, row),
  };
}
