import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../../database/index.js';
import { recordAuditEvent } from '../../audit/index.js';
import { visibleAssets } from '../visibility.js';
import { purgeAssets } from './purge.service.js';
import { deleteRights, mayDelete } from './rights.js';

export interface DeleteResult {
  deleted: string[];
}

export interface RestoreResult {
  restored: string[];
  /** Dropped from the trash: the owner already has these bytes in the archive. */
  alreadyLive: string[];
}

const notFound = (id: string) => new NotFoundException({ code: 'NOT_FOUND', params: { id } });
const forbidden = (id: string) => new ForbiddenException({ code: 'FORBIDDEN', params: { id } });

/**
 * The caller's trash: their own deleted assets and, with `asset:manage`, every deleted family
 * asset. Another member's private asset is never in it.
 */
export function inTrash(trx: Transaction<DB>, ctx: FamilyContext, manage: boolean) {
  return trx
    .selectFrom('asset')
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.deletedAt', 'is not', null)
    .where((eb) =>
      manage
        ? eb.or([eb('asset.ownerId', '=', ctx.userId), eb('asset.visibility', '=', 'family')])
        : eb('asset.ownerId', '=', ctx.userId),
    );
}

/** Moving assets to the trash and back. */
@Injectable()
export class TrashService {
  constructor(private readonly familyDb: FamilyDb) {}

  /** All or nothing: an id the caller cannot see or may not delete fails the whole request. */
  async delete(ctx: FamilyContext, ids: string[]): Promise<DeleteResult> {
    return this.familyDb.run(ctx, async (trx) => {
      const rights = await deleteRights(trx, ctx);
      const rows = await visibleAssets(trx, ctx)
        .where('asset.familyId', '=', ctx.familyId)
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId'])
        .forUpdate()
        .execute();
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) {
        const row = found.get(id);
        if (!row) throw notFound(id);
        if (!mayDelete(rights, ctx, row)) throw forbidden(id);
      }
      const now = new Date();
      await trx
        .updateTable('asset')
        .set({ deletedAt: now, deletedBy: ctx.userId, updatedAt: now })
        .where('id', 'in', ids)
        .execute();
      for (const id of ids) {
        await recordAuditEvent(trx, {
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'asset.delete',
          targetType: 'asset',
          targetId: id,
        });
      }
      return { deleted: ids };
    });
  }

  /**
   * Brings assets back from the caller's trash. One whose owner already has the same bytes live
   * (uploaded again after deleting) is dropped for good instead, so an owner never holds two.
   */
  async restore(ctx: FamilyContext, ids: string[]): Promise<RestoreResult> {
    return this.familyDb.run(ctx, async (trx) => {
      const { others } = await deleteRights(trx, ctx);
      const rows = await inTrash(trx, ctx, others)
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId', 'asset.blobId'])
        .orderBy('asset.id')
        .forUpdate()
        .execute();
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) {
        if (!found.has(id)) throw notFound(id);
      }
      const restored: string[] = [];
      const alreadyLive: string[] = [];
      for (const id of ids) {
        const row = found.get(id)!;
        const live = await trx
          .selectFrom('asset')
          .select('id')
          .where('familyId', '=', ctx.familyId)
          .where('blobId', '=', row.blobId)
          .where((eb) =>
            row.ownerId === null ? eb('ownerId', 'is', null) : eb('ownerId', '=', row.ownerId),
          )
          .where('deletedAt', 'is', null)
          .executeTakeFirst();
        if (live) {
          await purgeAssets(trx, ctx.familyId, ctx.userId, [id]);
          alreadyLive.push(id);
          continue;
        }
        await trx
          .updateTable('asset')
          .set({ deletedAt: null, deletedBy: null, updatedAt: new Date() })
          .where('id', '=', id)
          .execute();
        await recordAuditEvent(trx, {
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'asset.restore',
          targetType: 'asset',
          targetId: id,
        });
        restored.push(id);
      }
      return { restored, alreadyLive };
    });
  }
}
