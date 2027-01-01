import { type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';

/**
 * These assets and the pages of the documents made of them (A8d): a page goes where its document
 * goes, and is never counted apart.
 */
const withPages = (ids: string[]) =>
  sql<boolean>`(asset.id = any(${ids}::uuid[]) or asset.page_of = any(${ids}::uuid[]))`;

/** The file an asset was uploaded as; `blob_id` may show a corrected copy of it (assets module). */
const uploadedBlob = sql<string>`coalesce(asset.original_blob_id, asset.blob_id)`;

/**
 * A member who leaves or is removed: their live private assets go to the trash, marked so that
 * coming back restores exactly those. Nobody else can see them there, and the nightly purge
 * erases them with the rest of the trash. Returns how many were moved.
 */
export async function trashPrivateFiles(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
  actorId: string,
  now: Date,
): Promise<number> {
  const ids = (
    await trx
      .selectFrom('asset')
      .select('id')
      .where('familyId', '=', familyId)
      .where('ownerId', '=', memberUserId)
      .where('visibility', '=', 'private')
      .where('deletedAt', 'is', null)
      .where('pageOf', 'is', null)
      .orderBy('id')
      .forUpdate()
      .execute()
  ).map((r) => r.id);
  if (ids.length === 0) return 0;
  await trx
    .updateTable('asset')
    .set({ deletedAt: now, deletedBy: actorId, updatedAt: now, trashedWithMember: true })
    .where(withPages(ids))
    .execute();
  for (const id of ids) {
    await recordAuditEvent(trx, {
      familyId,
      actorId,
      action: 'asset.delete',
      targetType: 'asset',
      targetId: id,
    });
  }
  return ids.length;
}

/**
 * A member who leaves or is removed: their private albums are hidden from everyone until they
 * come back, or the nightly purge erases them, and the links to them are closed for good. Their
 * family albums stay with the family, open or not. Returns how many were hidden.
 */
export async function hidePrivateAlbums(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
  actorId: string,
  now: Date,
): Promise<number> {
  const hidden = await trx
    .updateTable('album')
    .set({ hiddenWithMemberAt: now, updatedAt: now })
    .where('familyId', '=', familyId)
    .where('authorId', '=', memberUserId)
    .where('visibility', '=', 'private')
    .where('hiddenWithMemberAt', 'is', null)
    .returning('id')
    .execute();
  const closed = await dropAlbumLinks(
    trx,
    familyId,
    hidden.map((album) => album.id),
  );
  for (const id of closed) {
    await recordAuditEvent(trx, {
      familyId,
      actorId,
      action: 'album.link-close',
      targetType: 'album',
      targetId: id,
    });
  }
  return hidden.length;
}

/**
 * Deletes the links of these albums; the ZIPs' keys go to orphan_object. Returns the albums that
 * had one. Tables only: identity does not import the archive's modules.
 */
export async function dropAlbumLinks(
  trx: Transaction<DB>,
  familyId: string,
  albumIds: readonly string[],
): Promise<string[]> {
  if (albumIds.length === 0) return [];
  const links = await trx
    .selectFrom('albumLink')
    .select(['id', 'albumId'])
    .where('familyId', '=', familyId)
    .where('albumId', 'in', albumIds)
    .forUpdate()
    .execute();
  if (links.length === 0) return [];
  const ids = links.map((link) => link.id);
  // Locked, so that a ZIP finished meanwhile is not deleted before its key is read; newest first,
  // as the nightly clean-up locks them (`LinkZipCleanup`), or the two could wait for each other.
  const zips = await trx
    .selectFrom('albumLinkZip')
    .select('storageKey')
    .where('familyId', '=', familyId)
    .where('linkId', 'in', ids)
    .orderBy('id', 'desc')
    .forUpdate()
    .execute();
  const keys = zips.flatMap((zip) => (zip.storageKey ? [zip.storageKey] : []));
  await trx.deleteFrom('albumLink').where('id', 'in', ids).execute();
  if (keys.length > 0) {
    await trx
      .insertInto('orphanObject')
      .values(keys.map((storageKey) => ({ familyId, storageKey })))
      .execute();
  }
  return links.map((link) => link.albumId);
}

/**
 * What the archive does, in the same transaction, with the files a returning member got back.
 * Identity does not import assets, which provides it; an app without the archive has none.
 */
export const FILES_ARE_BACK = Symbol('FILES_ARE_BACK');
export type FilesAreBack = (
  trx: Transaction<DB>,
  familyId: string,
  assetIds: string[],
) => Promise<void>;

/**
 * A member is back: their hidden albums return, and the private assets that went to the trash with
 * them come back; a download of those files asked for meanwhile goes. One whose
 * owner already has the same bytes live stays in the trash, unmarked, and expires as usual; a
 * document made of pages always comes back whole.
 * Returns the restored ids: the caller tells the archive (`FilesAreBack`).
 */
export async function restoreMemberFiles(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
): Promise<string[]> {
  await dropExports(trx, familyId, memberUserId, 'departed');
  await trx
    .updateTable('album')
    .set({ hiddenWithMemberAt: null, updatedAt: new Date() })
    .where('familyId', '=', familyId)
    .where('authorId', '=', memberUserId)
    .where('hiddenWithMemberAt', 'is not', null)
    .execute();
  const rows = await trx
    .selectFrom('asset')
    .select(['id', 'pagesVersion', uploadedBlob.as('uploaded')])
    .where('familyId', '=', familyId)
    .where('ownerId', '=', memberUserId)
    .where('trashedWithMember', '=', true)
    .where('pageOf', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute();
  const restored: string[] = [];
  for (const row of rows) {
    const live =
      row.pagesVersion === null &&
      (await trx
        .selectFrom('asset')
        .select('id')
        .where('familyId', '=', familyId)
        .where('ownerId', '=', memberUserId)
        .where(uploadedBlob, '=', row.uploaded)
        .where('deletedAt', 'is', null)
        .where('pageOf', 'is', null)
        .where('pagesVersion', 'is', null)
        .executeTakeFirst());
    const now = new Date();
    if (live) {
      await trx
        .updateTable('asset')
        .set({ trashedWithMember: false, updatedAt: now })
        .where('id', '=', row.id)
        .execute();
      continue;
    }
    await trx
      .updateTable('asset')
      .set({ deletedAt: null, deletedBy: null, trashedWithMember: false, updatedAt: now })
      .where(withPages([row.id]))
      .execute();
    await recordAuditEvent(trx, {
      familyId,
      actorId: memberUserId,
      action: 'asset.restore',
      targetType: 'asset',
      targetId: row.id,
    });
    restored.push(row.id);
  }
  return restored;
}

/** How many live private assets the user has in the family: their own leave preview only. */
export async function countPrivateFiles(
  trx: Transaction<DB>,
  familyId: string,
  userId: string,
): Promise<number> {
  const { n } = await trx
    .selectFrom('asset')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('familyId', '=', familyId)
    .where('ownerId', '=', userId)
    .where('visibility', '=', 'private')
    .where('deletedAt', 'is', null)
    .where('pageOf', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(n);
}

/**
 * A member who leaves or is removed: their ZIP downloads go (an export is its requester's alone),
 * the objects parked for the nightly sweep. Tables only: identity does not import exports.
 */
export async function dropMemberExports(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
): Promise<void> {
  await dropExports(trx, familyId, memberUserId);
}

/** A member who may no longer export the family's archive: those they have go, finished or not. */
export async function dropFamilyExports(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
): Promise<void> {
  await dropExports(trx, familyId, memberUserId, 'family');
}

async function dropExports(
  trx: Transaction<DB>,
  familyId: string,
  userId: string,
  kind?: 'departed' | 'family',
): Promise<void> {
  let q = trx
    .selectFrom('export')
    .select('id')
    .where('familyId', '=', familyId)
    .where('userId', '=', userId);
  if (kind) q = q.where('kind', '=', kind);
  const ids = (await q.forUpdate().execute()).map((row) => row.id);
  if (ids.length === 0) return;
  const keys = await exportStorageKeys(trx, familyId, ids);
  await trx.deleteFrom('export').where('id', 'in', ids).execute();
  if (keys.length === 0) return;
  await trx
    .insertInto('orphanObject')
    .values(keys.map((storageKey) => ({ familyId, storageKey })))
    .execute();
}

/** Every object these exports hold: their own ZIP, or the ZIPs of their parts. */
export async function exportStorageKeys(
  trx: Transaction<DB>,
  familyId: string,
  exportIds: string[],
): Promise<string[]> {
  if (exportIds.length === 0) return [];
  const own = await trx
    .selectFrom('export')
    .select('storageKey')
    .where('familyId', '=', familyId)
    .where('id', 'in', exportIds)
    .execute();
  const parts = await trx
    .selectFrom('exportPart')
    .select('storageKey')
    .where('familyId', '=', familyId)
    .where('exportId', 'in', exportIds)
    .execute();
  return [...own, ...parts].flatMap((row) => (row.storageKey ? [row.storageKey] : []));
}
