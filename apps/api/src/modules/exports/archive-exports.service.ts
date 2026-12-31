import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { FamilyDb } from '../../database/index.js';
import { contentDisposition, uploadedBlob, visibleWithPages } from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import {
  ARCHIVE_MAX_ACTIVE,
  type BuildPartJob,
  EXPORT_BUILD_LARGE,
  PART_RETRY,
  EXPORT_URL_SECONDS,
} from './export-limits.js';
import {
  type ArchiveKind,
  type ExportRow,
  type ExportView,
  exportNotFound,
  exportView,
  ownExport,
} from './export-view.js';
import { type PlanFile, planParts } from './part-plan.js';

export interface ArchiveEstimate {
  items: number;
  bytes: number;
  parts: number;
}

const NAMES: Record<ArchiveKind, string> = {
  mine: 'my-archive',
  family: 'family-archive',
  departed: 'private-files',
};

const empty = () => new UnprocessableEntityException({ code: 'EXPORT_EMPTY', params: {} });

/** What the files come to; none is EXPORT_EMPTY. */
export function estimateArchive(files: PlanFile[]): ArchiveEstimate {
  if (files.length === 0) throw empty();
  const parts = planParts(files);
  return {
    items: files.length,
    bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
    parts: parts.length,
  };
}

/** Whether `error` is the database refusing a second archive export in progress. */
function isBusy(error: unknown): boolean {
  return (error as { constraint?: string } | null)?.constraint === 'export_one_archive_idx';
}

/**
 * Stores an archive export with its parts planned, and queues the first; each part queues the
 * next when it is done. A second one in progress is EXPORT_BUSY: the database decides, so two
 * requests at once cannot both pass.
 */
export async function startArchiveExport(
  trx: Transaction<DB>,
  jobs: JobsService,
  ctx: FamilyContext,
  kind: ArchiveKind,
  files: PlanFile[],
): Promise<ExportView> {
  const { items, bytes } = estimateArchive(files);
  const now = new Date();
  let row: ExportRow;
  try {
    row = await trx
      .insertInto('export')
      .values({
        familyId: ctx.familyId,
        userId: ctx.userId,
        kind,
        name: `${NAMES[kind]}-${now.toISOString().slice(0, 10)}`,
        format: 'original',
        assetIds: [],
        total: items,
        bytes,
        createdAt: now,
        updatedAt: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  } catch (error) {
    if (!isBusy(error)) throw error;
    throw new HttpException(
      { code: 'EXPORT_BUSY', params: { maxActive: ARCHIVE_MAX_ACTIVE } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  for (const [index, part] of planParts(files).entries()) {
    await trx
      .insertInto('exportPart')
      .values({ familyId: ctx.familyId, exportId: row.id, number: index + 1, ...part })
      .execute();
  }
  const job: BuildPartJob = { ...ctx, exportId: row.id, part: 1 };
  await jobs.send(trx, EXPORT_BUILD_LARGE, job, PART_RETRY);
  return exportView(trx, row);
}

/** A presigned download of a ready part of `row`. */
export async function partFileUrl(
  trx: Transaction<DB>,
  storage: BlobStorage,
  row: ExportRow,
  number: string,
): Promise<string> {
  if (!/^[1-9]\d{0,5}$/.test(number)) throw exportNotFound();
  const part = await trx
    .selectFrom('exportPart')
    .select(['status', 'storageKey'])
    .where('exportId', '=', row.id)
    .where('number', '=', Number(number))
    .executeTakeFirst();
  if (!part) throw exportNotFound();
  const open = row.status === 'building' || row.status === 'queued' || row.status === 'ready';
  if (!open || part.status !== 'ready' || !part.storageKey) {
    throw new HttpException({ code: 'EXPORT_NOT_READY', params: {} }, HttpStatus.CONFLICT);
  }
  return storage.presignGet(part.storageKey, {
    expiresIn: EXPORT_URL_SECONDS,
    contentType: 'application/zip',
    contentDisposition: contentDisposition(`${row.name}-${number}.zip`, 'attachment'),
  });
}

/** Everything of one's own, or the family's archive, in parts with metadata (A10b). */
@Injectable()
export class ArchiveExportsService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  estimate(ctx: FamilyContext, kind: 'mine' | 'family'): Promise<ArchiveEstimate> {
    return this.familyDb.run(ctx, async (trx) => estimateArchive(await files(trx, ctx, kind)));
  }

  create(ctx: FamilyContext, kind: 'mine' | 'family'): Promise<ExportView> {
    return this.familyDb.run(ctx, async (trx) => {
      const view = await startArchiveExport(trx, this.jobs, ctx, kind, await files(trx, ctx, kind));
      if (kind === 'family') {
        // No counts: they would include the requester's own private files.
        await recordAuditEvent(trx, {
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'archive.export',
          targetType: 'family',
          targetId: ctx.familyId,
        });
      }
      return view;
    });
  }

  partUrl(ctx: FamilyContext, id: string, number: string): Promise<string> {
    return this.familyDb.run(ctx, async (trx) =>
      partFileUrl(trx, this.storage, await ownExport(trx, ctx, id), number),
    );
  }
}

/** What the export packs: the caller's own live files, or every one they see. */
async function files(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  kind: 'mine' | 'family',
): Promise<PlanFile[]> {
  const seen = visibleWithPages(trx, ctx).where('asset.familyId', '=', ctx.familyId);
  return planFiles(kind === 'mine' ? seen.where('asset.ownerId', '=', ctx.userId) : seen);
}

/**
 * The chosen assets as the plan takes them, oldest first; the pages of a document (A8d) together
 * where it is. A document made of pages is no file of its own: its PDF is made of theirs.
 */
export async function planFiles(assets: ReturnType<typeof visibleWithPages>): Promise<PlanFile[]> {
  const rows = await assets
    .where('asset.pagesVersion', 'is', null)
    .innerJoin('blob', (join) => join.on('blob.id', '=', uploadedBlob))
    .leftJoin('asset as document', 'document.id', 'asset.pageOf')
    .leftJoin('documentMeta', 'documentMeta.assetId', 'document.id')
    .select([
      'asset.id',
      'asset.originalName',
      'asset.kind',
      'asset.sortAt',
      'asset.createdAt',
      'asset.pageOf',
      'asset.pageNumber',
      'documentMeta.title',
      'blob.size',
      sql<number>`(select count(*) from asset other where other.page_of = asset.page_of)::int`.as(
        'pages',
      ),
    ])
    .orderBy(sql`coalesce(document.sort_at, asset.sort_at)`, 'asc')
    .orderBy(sql`coalesce(document.id, asset.id)`, 'asc')
    .orderBy('asset.pageNumber', 'asc')
    .execute();
  return rows.map(({ size, createdAt, pageOf, pageNumber, title, pages, ...row }) => ({
    ...row,
    createdAt: new Date(createdAt),
    bytes: Number(size),
    ...(pageOf !== null && {
      page: { document: pageOf, title: title ?? row.originalName, number: pageNumber!, pages },
    }),
  }));
}
