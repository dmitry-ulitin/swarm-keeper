import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { albumRights, findVisible, mayCloseLink, mayOpenLink } from '../albums/index.js';
import { visibleAssets } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { dropAlbumLinks, publicUrl } from '../identity/index.js';
import { guestAssets } from './guest-assets.js';
import { newSecret } from './secret.js';

/** The open link of an album, as one member sees it. */
export interface AlbumLink {
  /** Null for an author who may only close it. */
  url: string | null;
  openedAt: string;
  /** The account name of who opened or last replaced it. */
  openedBy: string | null;
  /** Photos and videos of the album the caller sees and friends do not. */
  hidden: number;
}

const forbidden = () => new ForbiddenException({ code: 'FORBIDDEN', params: {} });
const linkNotFound = () => new NotFoundException({ code: 'LINK_NOT_FOUND', params: {} });

/**
 * Opens, replaces and closes the link of an album. Each change locks the album's row, so two at
 * once end in one link.
 */
@Injectable()
export class LinksService {
  private readonly base = publicUrl();

  constructor(private readonly familyDb: FamilyDb) {}

  get(ctx: FamilyContext, albumId: string): Promise<AlbumLink> {
    return this.familyDb.run(ctx, async (trx) => {
      const { mayOpen } = await allowed(trx, ctx, albumId, 'close');
      const link = await this.read(trx, ctx, albumId, mayOpen);
      if (!link) throw linkNotFound();
      return link;
    });
  }

  open(ctx: FamilyContext, albumId: string): Promise<AlbumLink> {
    return this.familyDb.run(ctx, async (trx) => {
      await allowed(trx, ctx, albumId, 'open', { forUpdate: true });
      const open = await this.read(trx, ctx, albumId, true);
      if (open) return open;
      await insert(trx, ctx, albumId);
      await changed(trx, ctx, albumId, 'album.link-open');
      return (await this.read(trx, ctx, albumId, true))!;
    });
  }

  replace(ctx: FamilyContext, albumId: string): Promise<AlbumLink> {
    return this.familyDb.run(ctx, async (trx) => {
      await allowed(trx, ctx, albumId, 'open', { forUpdate: true });
      // The old row goes with its ZIPs, so nothing made for the old link is left behind.
      const dropped = await dropAlbumLinks(trx, ctx.familyId, [albumId]);
      if (dropped.length === 0) throw linkNotFound();
      await insert(trx, ctx, albumId);
      await changed(trx, ctx, albumId, 'album.link-replace');
      return (await this.read(trx, ctx, albumId, true))!;
    });
  }

  close(ctx: FamilyContext, albumId: string): Promise<void> {
    return this.familyDb.run(ctx, async (trx) => {
      await allowed(trx, ctx, albumId, 'close', { forUpdate: true });
      const dropped = await dropAlbumLinks(trx, ctx.familyId, [albumId]);
      if (dropped.length > 0) await changed(trx, ctx, albumId, 'album.link-close');
    });
  }

  /** The album's link as the caller sees it, if it is open. */
  private async read(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    albumId: string,
    withUrl: boolean,
  ): Promise<AlbumLink | null> {
    const link = await trx
      .selectFrom('albumLink')
      .leftJoin('user', 'user.id', 'albumLink.openedBy')
      .select(['albumLink.secret', 'albumLink.openedAt', 'user.name as openedBy'])
      .where('albumLink.albumId', '=', albumId)
      .executeTakeFirst();
    if (!link) return null;
    return {
      url: withUrl ? `${this.base}/s/${link.secret}` : null,
      openedAt: link.openedAt.toISOString(),
      openedBy: link.openedBy,
      hidden: await countHidden(trx, ctx, albumId),
    };
  }
}

/** The caller sees the album and may do this with its link, else 404 or 403. */
async function allowed(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
  action: 'open' | 'close',
  lock: { forUpdate?: boolean } = {},
): Promise<{ mayOpen: boolean }> {
  const album = await findVisible(trx, ctx, albumId, lock);
  const rights = await albumRights(trx, ctx);
  const may = action === 'open' ? mayOpenLink : mayCloseLink;
  if (!may(rights, ctx, album)) throw forbidden();
  return { mayOpen: mayOpenLink(rights, ctx, album) };
}

/**
 * Only what the caller sees is counted: in a family album that is their own private items alone,
 * so nobody learns that somebody else has private photos in it.
 */
async function countHidden(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
): Promise<number> {
  const { n } = await visibleAssets(trx, ctx)
    .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
    .where('albumAsset.albumId', '=', albumId)
    .where('asset.kind', 'in', ['photo', 'video'])
    .where('asset.id', 'not in', guestAssets(trx, albumId).select('asset.id'))
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(n);
}

async function insert(trx: Transaction<DB>, ctx: FamilyContext, albumId: string): Promise<void> {
  await trx
    .insertInto('albumLink')
    .values({ familyId: ctx.familyId, albumId, secret: newSecret(), openedBy: ctx.userId })
    .execute();
}

/** `linkOpen` travels in the album's record, so a change of the link touches it. */
async function changed(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  albumId: string,
  action: 'album.link-open' | 'album.link-replace' | 'album.link-close',
): Promise<void> {
  await trx.updateTable('album').set({ updatedAt: new Date() }).where('id', '=', albumId).execute();
  await recordAuditEvent(trx, {
    familyId: ctx.familyId,
    actorId: ctx.userId,
    action,
    targetType: 'album',
    targetId: albumId,
  });
}
