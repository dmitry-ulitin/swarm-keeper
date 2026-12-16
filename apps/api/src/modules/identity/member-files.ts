import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';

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
      .orderBy('id')
      .forUpdate()
      .execute()
  ).map((r) => r.id);
  if (ids.length === 0) return 0;
  await trx
    .updateTable('asset')
    .set({ deletedAt: now, deletedBy: actorId, updatedAt: now, trashedWithMember: true })
    .where('id', 'in', ids)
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
 * A member is back: the private assets that went to the trash with them come back. One whose
 * owner already has the same bytes live stays in the trash, unmarked, and expires as usual.
 * Returns the restored ids.
 */
export async function restoreMemberFiles(
  trx: Transaction<DB>,
  familyId: string,
  memberUserId: string,
): Promise<string[]> {
  const rows = await trx
    .selectFrom('asset')
    .select(['id', 'blobId'])
    .where('familyId', '=', familyId)
    .where('ownerId', '=', memberUserId)
    .where('trashedWithMember', '=', true)
    .orderBy('id')
    .forUpdate()
    .execute();
  const restored: string[] = [];
  for (const row of rows) {
    const live = await trx
      .selectFrom('asset')
      .select('id')
      .where('familyId', '=', familyId)
      .where('ownerId', '=', memberUserId)
      .where('blobId', '=', row.blobId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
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
      .where('id', '=', row.id)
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
    .executeTakeFirstOrThrow();
  return Number(n);
}
