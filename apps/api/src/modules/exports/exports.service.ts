import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Selectable, Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { FamilyDb } from '../../database/index.js';
import { visibleAlbums } from '../albums/index.js';
import { contentDisposition, isUuid, orphanKeys, visibleAssets } from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import type { ExportFormat, ExportTarget } from './export-input.js';
import {
  type BuildExportJob,
  EXPORT_MAX_ACTIVE,
  EXPORT_MAX_BYTES,
  EXPORT_MAX_ITEMS,
  EXPORT_RETRY,
  laneFor,
} from './export-limits.js';
import { exportFileName } from './zip-entries.js';

type Export = DB['export'];

/** An export as its requester sees it. */
export interface ExportView {
  id: string;
  kind: 'selection' | 'album';
  name: string;
  format: ExportFormat;
  status: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled';
  done: number;
  total: number;
  skipped: number;
  keptOriginal: number;
  size: number | null;
  error: string | null;
  createdAt: string;
  readyAt: string | null;
  expiresAt: string | null;
}

/** A presigned download stays valid long enough to start; S3 checks it only at the start. */
const URL_SECONDS = 60 * 60;

const notFound = () => new NotFoundException({ code: 'EXPORT_NOT_FOUND', params: {} });
const albumNotFound = () => new NotFoundException({ code: 'ALBUM_NOT_FOUND', params: {} });

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

function toView(row: Selectable<Export>): ExportView {
  return {
    id: row.id,
    kind: row.kind as ExportView['kind'],
    name: row.name,
    format: row.format as ExportFormat,
    status: row.status as ExportView['status'],
    done: row.done,
    total: row.total,
    skipped: row.skipped,
    keptOriginal: row.keptOriginal,
    size: row.size === null ? null : Number(row.size),
    error: row.error,
    createdAt: iso(row.createdAt)!,
    readyAt: iso(row.readyAt),
    expiresAt: iso(row.expiresAt),
  };
}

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
      return toView(row);
    });
  }

  list(ctx: FamilyContext): Promise<{ items: ExportView[] }> {
    return this.familyDb.run(ctx, async (trx) => {
      const rows = await trx
        .selectFrom('export')
        .selectAll()
        .where('userId', '=', ctx.userId)
        .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', new Date())]))
        .orderBy('createdAt', 'desc')
        .orderBy('id', 'desc')
        .execute();
      return { items: rows.map(toView) };
    });
  }

  get(ctx: FamilyContext, id: string): Promise<ExportView> {
    return this.familyDb.run(ctx, async (trx) => toView(await own(trx, ctx, id)));
  }

  async fileUrl(ctx: FamilyContext, id: string): Promise<string> {
    const row = await this.familyDb.run(ctx, (trx) => own(trx, ctx, id));
    if (row.status !== 'ready' || !row.storageKey) {
      throw new HttpException({ code: 'EXPORT_NOT_READY', params: {} }, HttpStatus.CONFLICT);
    }
    return this.storage.presignGet(row.storageKey, {
      expiresIn: URL_SECONDS,
      contentType: 'application/zip',
      contentDisposition: contentDisposition(row.name, 'attachment'),
    });
  }

  /** Cancels an export still waiting or being built; deletes any other, with its ZIP. */
  async remove(ctx: FamilyContext, id: string): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      const row = await own(trx, ctx, id, true);
      if (row.status === 'queued' || row.status === 'building') {
        await trx
          .updateTable('export')
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where('id', '=', row.id)
          .execute();
        return;
      }
      await trx.deleteFrom('export').where('id', '=', row.id).execute();
      if (row.storageKey) await orphanKeys(trx, ctx.familyId, [row.storageKey]);
    });
  }
}

/** The caller's own export, else EXPORT_NOT_FOUND (another member's included). */
async function own(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
  forUpdate = false,
): Promise<Selectable<Export>> {
  if (!isUuid(id)) throw notFound();
  let q = trx
    .selectFrom('export')
    .selectAll()
    .where('id', '=', id.toLowerCase())
    .where('userId', '=', ctx.userId);
  if (forUpdate) q = q.forUpdate();
  const row = await q.executeTakeFirst();
  if (!row) throw notFound();
  return row;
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
