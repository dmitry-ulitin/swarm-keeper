import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { isUuid } from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import {
  type ArchiveEstimate,
  estimateArchive,
  partFileUrl,
  planFiles,
  startArchiveExport,
} from './archive-exports.service.js';
import { departedAssets, eraseDate } from './departed.js';
import {
  type ExportRow,
  type ExportView,
  exportNotFound,
  exportView,
  removeExport,
} from './export-view.js';

export interface DepartedFiles extends ArchiveEstimate {
  familyName: string;
  eraseAt: string;
  export: ExportView | null;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });

/**
 * The private files of someone who left a family, downloaded without rejoining. The one place
 * where the family comes from the URL and not from a member row: every method first requires files
 * of the caller's own that left with them, and reaches nothing else. A stranger, a member and a
 * family that does not exist all get the same NOT_FOUND.
 */
@Injectable()
export class DepartedService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  summary(userId: string, familyId: string): Promise<DepartedFiles> {
    return this.run(userId, familyId, async (trx, ctx) => {
      const family = await trx
        .selectFrom('organization')
        .select('name')
        .where('id', '=', ctx.familyId)
        .executeTakeFirstOrThrow();
      const eraseAt = await eraseDate(trx, ctx);
      if (!eraseAt) throw notFound();
      const row = await latest(trx, ctx);
      return {
        familyName: family.name,
        // The page asks every 2 s while an archive is prepared: its parts already know the totals.
        ...((row && (await plannedTotals(trx, row))) ??
          estimateArchive(await planFiles(departedAssets(trx, ctx)))),
        eraseAt: eraseAt.toISOString(),
        export: row ? await exportView(trx, row) : null,
      };
    });
  }

  create(userId: string, familyId: string): Promise<ExportView> {
    return this.run(userId, familyId, async (trx, ctx) => {
      // A new one replaces those that ended, so their ZIPs do not pile up.
      const ended = await trx
        .selectFrom('export')
        .selectAll()
        .where('userId', '=', ctx.userId)
        .where('kind', '=', 'departed')
        .where('status', 'not in', ['queued', 'building'])
        .forUpdate()
        .execute();
      for (const row of ended) await removeExport(trx, ctx.familyId, row);
      const files = await planFiles(departedAssets(trx, ctx));
      return startArchiveExport(trx, this.jobs, ctx, 'departed', files);
    });
  }

  remove(userId: string, familyId: string): Promise<void> {
    return this.run(userId, familyId, async (trx, ctx) => {
      const row = await latest(trx, ctx, true);
      if (!row) throw exportNotFound();
      await removeExport(trx, ctx.familyId, row);
    });
  }

  partUrl(userId: string, familyId: string, number: string): Promise<string> {
    return this.run(userId, familyId, async (trx, ctx) => {
      const row = await latest(trx, ctx);
      if (!row) throw exportNotFound();
      return partFileUrl(trx, this.storage, row, number);
    });
  }

  private async run<T>(
    userId: string,
    familyId: string,
    fn: (trx: Transaction<DB>, ctx: FamilyContext) => Promise<T>,
  ): Promise<T> {
    if (!isUuid(familyId)) throw notFound();
    const ctx: FamilyContext = { familyId: familyId.toLowerCase(), userId };
    return this.familyDb.run(ctx, async (trx) => {
      const any = await departedAssets(trx, ctx).select('asset.id').limit(1).executeTakeFirst();
      if (!any) throw notFound();
      return fn(trx, ctx);
    });
  }
}

/**
 * What an export of these files holds, as planned; null for one that failed. The files cannot
 * have changed since: nobody but their owner reaches them, and coming back drops the export.
 */
async function plannedTotals(
  trx: Transaction<DB>,
  row: ExportRow,
): Promise<ArchiveEstimate | null> {
  if (!['queued', 'building', 'ready'].includes(row.status)) return null;
  const { parts, bytes } = await trx
    .selectFrom('exportPart')
    .select((eb) => [eb.fn.countAll<string>().as('parts'), eb.fn.sum<string>('bytes').as('bytes')])
    .where('exportId', '=', row.id)
    .executeTakeFirstOrThrow();
  return { items: row.total, bytes: Number(bytes ?? 0), parts: Number(parts) };
}

/** The caller's newest download of these files that is of any use: not cancelled, not expired. */
async function latest(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  forUpdate = false,
): Promise<ExportRow | undefined> {
  let q = trx
    .selectFrom('export')
    .selectAll()
    .where('userId', '=', ctx.userId)
    .where('kind', '=', 'departed')
    .where('status', '!=', 'cancelled')
    .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', new Date())]))
    .orderBy('createdAt', 'desc')
    .orderBy('id', 'desc')
    .limit(1);
  if (forUpdate) q = q.forUpdate();
  return q.executeTakeFirst();
}
