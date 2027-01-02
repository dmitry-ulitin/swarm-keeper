import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { memberCan } from '../identity/index.js';

/** The caller's album rights from their family role. */
export interface AlbumRights {
  create: boolean;
  updateOwn: boolean;
  deleteOwn: boolean;
  manage: boolean;
}

export interface AlbumOwnership {
  authorId: string | null;
  visibility: string;
}

export async function albumRights(trx: Transaction<DB>, ctx: FamilyContext): Promise<AlbumRights> {
  const can = (action: string) => memberCan(trx, ctx.familyId, ctx.userId, 'album', action);
  return {
    create: await can('create'),
    updateOwn: await can('update'),
    deleteOwn: await can('delete'),
    manage: await can('manage'),
  };
}

const isAuthor = (ctx: FamilyContext, album: AlbumOwnership) => album.authorId === ctx.userId;

/** Rename and change the cover: the author, or `album.manage` on someone else's family album. */
export function mayEdit(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean {
  if (isAuthor(ctx, album)) return r.updateOwn;
  return album.visibility === 'family' && r.manage;
}

/**
 * Open and replace the link that shows it to friends: whoever may rename it. It lets new people in,
 * so a viewer may not, even to an album of their own.
 */
export function mayOpenLink(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean {
  return r.create && mayEdit(r, ctx, album);
}

/** Close that link: the same people, and its author as a viewer too. */
export function mayCloseLink(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean {
  return mayOpenLink(r, ctx, album) || isAuthor(ctx, album);
}

export function mayDeleteAlbum(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean {
  if (isAuthor(ctx, album)) return r.deleteOwn;
  return album.visibility === 'family' && r.manage;
}

/** Add photos: whoever may create albums, to a family album; only the author, to a private one. */
export function mayAdd(r: AlbumRights, ctx: FamilyContext, album: AlbumOwnership): boolean {
  if (album.visibility === 'family') return r.create;
  return isAuthor(ctx, album) && r.create;
}

/** Only the author switches who sees an album. */
export function mayChangeAlbumVisibility(
  r: AlbumRights,
  ctx: FamilyContext,
  album: AlbumOwnership,
): boolean {
  return isAuthor(ctx, album) && r.updateOwn;
}

/** Take a photo out: whoever added it, the album's author, or `album.manage` on a family album. */
export function mayRemove(
  r: AlbumRights,
  ctx: FamilyContext,
  album: AlbumOwnership,
  addedBy: string | null,
): boolean {
  if (isAuthor(ctx, album)) return r.updateOwn;
  if (album.visibility !== 'family') return false;
  return (addedBy === ctx.userId && r.create) || r.manage;
}
