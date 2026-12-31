import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import {
  type DB,
  type FamilyContext,
  FamilyDb,
  unlessDeadlocked,
} from '../../../database/index.js';
import { recordAuditEvent } from '../../audit/index.js';
import { TRASH_DAYS } from '../../identity/index.js';
import { JobsService } from '../../jobs/index.js';
import { facesAreBack } from '../face-request.js';
import { anyOf } from '../ids.js';
import { standsAlone, withPages } from '../pages.js';
import { uploadedBlob } from '../picture-edits.js';
import { LOCAL_TEXT, type TimelineItem, parseLimit, toItem } from '../timeline.service.js';
import { visibleAssets } from '../visibility.js';
import { PurgeService, purgeAssets } from './purge.service.js';
import { deleteRights, mayDelete } from './rights.js';

export interface DeleteResult {
  deleted: string[];
}

export interface RestoreResult {
  restored: string[];
  /** Dropped from the trash: the owner already has these bytes in the archive. */
  alreadyLive: string[];
}

/** Items stay in the trash this long, then the nightly purge deletes them for good. */
export { TRASH_DAYS };
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrashItem extends TimelineItem {
  deletedAt: string;
  expiresAt: string;
  deletedBy: { name: string } | null;
}

export interface TrashPage {
  items: TrashItem[];
  nextCursor: string | null;
}

/** Microseconds, at UTC: a cursor on `deleted_at` must not lose precision. */
const CURSOR_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.US';
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseCursor(value: unknown): { at: string; id: string } | null {
  if (value === undefined) return null;
  const invalid = new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'cursor' } });
  if (typeof value !== 'string') throw invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw invalid;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' ||
    typeof parsed[1] !== 'string' ||
    !CURSOR_TIME.test(parsed[0]) ||
    !UUID.test(parsed[1])
  ) {
    throw invalid;
  }
  return { at: parsed[0], id: parsed[1] };
}

const notFound = (id: string) => new NotFoundException({ code: 'NOT_FOUND', params: { id } });
const forbidden = (id: string) => new ForbiddenException({ code: 'FORBIDDEN', params: { id } });

/**
 * The caller's trash: their own deleted assets and, with `asset:manage`, every deleted family
 * asset. Another member's private asset is never in it, nor are pages apart from their document.
 */
export function inTrash(trx: Transaction<DB>, ctx: FamilyContext, manage: boolean) {
  return trx
    .selectFrom('asset')
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.deletedAt', 'is not', null)
    .where('asset.pageOf', 'is', null)
    .where((eb) =>
      manage
        ? eb.or([eb('asset.ownerId', '=', ctx.userId), eb('asset.visibility', '=', 'family')])
        : eb('asset.ownerId', '=', ctx.userId),
    );
}

/** Moving assets to the trash and back. */
@Injectable()
export class TrashService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly purger: PurgeService,
    private readonly jobs: JobsService,
  ) {}

  /** The caller's trash, most recently deleted first. */
  async page(ctx: FamilyContext, query: { cursor?: unknown; limit?: unknown }): Promise<TrashPage> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);
    const { rows, rights } = await this.familyDb.run(ctx, async (trx) => {
      const rights = await deleteRights(trx, ctx);
      let q = inTrash(trx, ctx, rights.others)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .leftJoin('user as deleter', 'deleter.id', 'asset.deletedBy')
        .where('asset.kind', 'in', ['photo', 'video', 'document'])
        .select([
          'asset.id',
          'asset.kind',
          'asset.status',
          'blob.width',
          'blob.height',
          'blob.durationMs',
          'asset.takenAtOffset',
          'asset.originalName',
          'asset.ownerId',
          'asset.visibility',
          'asset.pictureVersion',
          'asset.deletedAt',
          'deleter.name as deleter',
          sql<string | null>`to_char(asset.taken_at_local, ${LOCAL_TEXT})`.as('takenAtLocal'),
          sql<string>`to_char(asset.sort_at, ${LOCAL_TEXT})`.as('sortAt'),
          sql<string>`to_char(asset.deleted_at at time zone 'UTC', ${CURSOR_TEXT})`.as('cursorAt'),
        ]);
      if (cursor) {
        q = q.where(
          sql<boolean>`(asset.deleted_at, asset.id) < (${cursor.at}::timestamp at time zone 'UTC', ${cursor.id}::uuid)`,
        );
      }
      return {
        rights,
        rows: await q
          .orderBy('asset.deletedAt', 'desc')
          .orderBy('asset.id', 'desc')
          .limit(limit + 1)
          .execute(),
      };
    });
    const page = rows.slice(0, limit);
    const items = page.map((row): TrashItem => {
      const deletedAt = new Date(row.deletedAt!);
      return {
        // In the trash nobody changes who sees it: restore it first.
        ...toItem(row, mayDelete(rights, ctx, row), false),
        deletedAt: deletedAt.toISOString(),
        expiresAt: new Date(deletedAt.getTime() + TRASH_DAYS * DAY_MS).toISOString(),
        deletedBy: row.deleter === null ? null : { name: row.deleter },
      };
    });
    const last = page[page.length - 1];
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([last.cursorAt, last.id])).toString('base64url')
          : null,
    };
  }

  /** Deletes items of the caller's trash for good; an id not in it fails the request. */
  async purge(ctx: FamilyContext, ids: string[]): Promise<{ purged: string[] }> {
    await this.familyDb.run(ctx, async (trx) => {
      const { others } = await deleteRights(trx, ctx);
      const found = new Set(
        (
          await inTrash(trx, ctx, others).where('asset.id', 'in', ids).select('asset.id').execute()
        ).map((r) => r.id),
      );
      for (const id of ids) if (!found.has(id)) throw notFound(id);
      await purgeAssets(trx, ctx.familyId, ctx.userId, ids, this.jobs);
    });
    await this.purger.sweep(ctx.familyId);
    return { purged: ids };
  }

  /** Deletes everything in the caller's trash for good, in batches. */
  async empty(ctx: FamilyContext): Promise<{ purged: number }> {
    let purged = 0;
    for (;;) {
      const batch = await this.familyDb.run(ctx, async (trx) => {
        const { others } = await deleteRights(trx, ctx);
        const ids = (
          await inTrash(trx, ctx, others)
            .select('asset.id')
            .orderBy('asset.id')
            .limit(500)
            .execute()
        ).map((r) => r.id);
        await purgeAssets(trx, ctx.familyId, ctx.userId, ids, this.jobs);
        return ids.length;
      });
      purged += batch;
      if (batch < 500) break;
    }
    await this.purger.sweep(ctx.familyId);
    return { purged };
  }

  /** All or nothing: an id the caller cannot see or may not delete fails the whole request. */
  async delete(ctx: FamilyContext, ids: string[]): Promise<DeleteResult> {
    const work = async (trx: Transaction<DB>) => {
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
        .where('id', '=', anyOf(await withPages(trx, ids)))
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
    };
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
  }

  /**
   * Brings assets back from the caller's trash. One whose owner already has the same bytes live
   * (uploaded again after deleting) is dropped for good instead, so an owner never holds two. A
   * document made of pages always comes back, and all its pages with it.
   */
  async restore(ctx: FamilyContext, ids: string[]): Promise<RestoreResult> {
    const work = async (trx: Transaction<DB>) => {
      const { others } = await deleteRights(trx, ctx);
      const rows = await inTrash(trx, ctx, others)
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId', 'asset.pagesVersion', uploadedBlob.as('uploaded')])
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
        const live =
          row.pagesVersion === null &&
          (await trx
            .selectFrom('asset')
            .select('id')
            .where('familyId', '=', ctx.familyId)
            .where(uploadedBlob, '=', row.uploaded)
            .where((eb) =>
              row.ownerId === null ? eb('ownerId', 'is', null) : eb('ownerId', '=', row.ownerId),
            )
            .where('deletedAt', 'is', null)
            .where(standsAlone)
            .executeTakeFirst());
        if (live) {
          await purgeAssets(trx, ctx.familyId, ctx.userId, [id], this.jobs);
          alreadyLive.push(id);
          continue;
        }
        await trx
          .updateTable('asset')
          .set({ deletedAt: null, deletedBy: null, updatedAt: new Date() })
          .where('id', '=', anyOf(await withPages(trx, [id])))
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
      await facesAreBack(trx, this.jobs, ctx.familyId, restored);
      return { restored, alreadyLive };
    };
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
  }
}
