import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { FamilyDb } from '../../database/index.js';
import { visibleAlbums } from '../albums/index.js';
import { contentDisposition, orphanKeys, visibleAssets } from '../assets/index.js';
import { exportStorageKeys } from '../identity/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import type { ExportFormat, ExportTarget } from './export-input.js';
import {
  type BuildExportJob,
  EXPORT_MAX_ACTIVE,
  EXPORT_MAX_BYTES,
  EXPORT_MAX_ITEMS,
  EXPORT_RETRY,
  EXPORT_URL_SECONDS,
  laneFor,
} from './export-limits.js';
import {
  ARCHIVE_KINDS,
  type ExportView,
  exportView,
  exportViews,
  ownExport,
  releaseParts,
} from './export-view.js';
import { exportFileName } from './zip-entries.js';

const albumNotFound = () => new NotFoundException({ code: 'ALBUM_NOT_FOUND', params: {} });

/**
 * ZIP downloads of photos the caller sees: asked for here, built by the worker. An export is its
 * requester's alone, whatever their role: every query filters on `user_id`.
 */
@Injectable()
export class ExportsService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  estimate(ctx: FamilyContext, target: ExportTarget): Promise<{ items: number; bytes: number }> {
    return this.familyDb.run(ctx, async (trx) => {
      const set = await resolve(trx, ctx, target);
      return { items: set.ids.length, bytes: set.bytes };
    });
  }

  create(
    ctx: FamilyContext,
    input: { target: ExportTarget; format: ExportFormat },
  ): Promise<ExportView> {
    return this.familyDb.run(ctx, async (trx) => {
      const set = await resolve(trx, ctx, input.target);
      const active = await trx
        .selectFrom('export')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('userId', '=', ctx.userId)
        .where('kind', 'in', ['selection', 'album'])
        .where('status', 'in', ['queued', 'building'])
        .executeTakeFirstOrThrow();
      if (Number(active.n) >= EXPORT_MAX_ACTIVE) {
        throw new HttpException(
          { code: 'EXPORT_BUSY', params: { maxActive: EXPORT_MAX_ACTIVE } },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const now = new Date();
      const kind = 'albumId' in input.target ? 'album' : 'selection';
      const row = await trx
        .insertInto('export')
        .values({
          familyId: ctx.familyId,
          userId: ctx.userId,
          kind,
          albumId: set.album?.id ?? null,
          name: exportFileName({ kind, title: set.album?.title ?? null, createdAt: now }),
          format: input.format,
          assetIds: set.ids,
          total: set.ids.length,
          bytes: set.bytes,
          createdAt: now,
          updatedAt: now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const job: BuildExportJob = { familyId: ctx.familyId, userId: ctx.userId, exportId: row.id };
      await this.jobs.send(trx, laneFor(set.ids.length, set.bytes), job, EXPORT_RETRY);
      return exportView(trx, row);
    });
  }

  list(ctx: FamilyContext): Promise<{ items: ExportView[] }> {
    return this.familyDb.run(ctx, async (trx) => {
      const rows = await trx
        .selectFrom('export')
        .selectAll()
        .where('userId', '=', ctx.userId)
        .where('kind', '!=', 'departed')
        .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', new Date())]))
        .orderBy('createdAt', 'desc')
        .orderBy('id', 'desc')
        .execute();
      return { items: await exportViews(trx, rows) };
    });
  }

  get(ctx: FamilyContext, id: string): Promise<ExportView> {
    return this.familyDb.run(ctx, async (trx) => exportView(trx, await ownExport(trx, ctx, id)));
  }

  async fileUrl(ctx: FamilyContext, id: string): Promise<string> {
    const row = await this.familyDb.run(ctx, (trx) => ownExport(trx, ctx, id));
    if (ARCHIVE_KINDS.includes(row.kind)) {
      throw new HttpException({ code: 'EXPORT_IN_PARTS', params: {} }, HttpStatus.CONFLICT);
    }
    if (row.status !== 'ready' || !row.storageKey) {
      throw new HttpException({ code: 'EXPORT_NOT_READY', params: {} }, HttpStatus.CONFLICT);
    }
    return this.storage.presignGet(row.storageKey, {
      expiresIn: EXPORT_URL_SECONDS,
      contentType: 'application/zip',
      contentDisposition: contentDisposition(row.name, 'attachment'),
    });
  }

  /** Cancels an export still waiting or being built; deletes any other, with its ZIP. */
  async remove(ctx: FamilyContext, id: string): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      const row = await ownExport(trx, ctx, id, true);
      if (row.status === 'queued' || row.status === 'building') {
        // The parts already built go now; the one being built stops at its next check.
        if (ARCHIVE_KINDS.includes(row.kind)) await releaseParts(trx, ctx.familyId, [row.id]);
        await trx
          .updateTable('export')
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where('id', '=', row.id)
          .execute();
        return;
      }
      await orphanKeys(trx, ctx.familyId, await exportStorageKeys(trx, ctx.familyId, [row.id]));
      await trx.deleteFrom('export').where('id', '=', row.id).execute();
    });
  }
}

/**
 * What the caller sees of `target`, in timeline order: live assets that are theirs or the
 * family's. Too much is EXPORT_TOO_LARGE; nothing is EXPORT_EMPTY.
 */
async function resolve(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  target: ExportTarget,
): Promise<{ ids: string[]; bytes: number; album: { id: string; title: string } | null }> {
  let album: { id: string; title: string } | null = null;
  let q = visibleAssets(trx, ctx)
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .select(['asset.id', 'blob.size'])
    .where('asset.familyId', '=', ctx.familyId);
  if ('albumId' in target) {
    album =
      (await visibleAlbums(trx, ctx)
        .select(['album.id', 'album.title'])
        .where('album.id', '=', target.albumId)
        .executeTakeFirst()) ?? null;
    if (!album) throw albumNotFound();
    q = q
      .innerJoin('albumAsset', 'albumAsset.assetId', 'asset.id')
      .where('albumAsset.albumId', '=', album.id)
      .where('asset.kind', 'in', ['photo', 'video']);
  } else {
    q = q.where('asset.id', 'in', target.assetIds);
  }
  const rows = await q.orderBy('asset.sortAt', 'asc').orderBy('asset.id', 'asc').execute();
  const bytes = rows.reduce((sum, row) => sum + Number(row.size), 0);
  if (rows.length > EXPORT_MAX_ITEMS || bytes > EXPORT_MAX_BYTES) {
    throw new UnprocessableEntityException({
      code: 'EXPORT_TOO_LARGE',
      params: { maxItems: EXPORT_MAX_ITEMS, maxBytes: EXPORT_MAX_BYTES },
    });
  }
  if (rows.length === 0) {
    throw new UnprocessableEntityException({ code: 'EXPORT_EMPTY', params: {} });
  }
  return { ids: rows.map((row) => row.id), bytes, album };
}
