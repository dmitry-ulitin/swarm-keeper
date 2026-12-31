import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, FamilyDb, type FamilyContext } from '../../database/index.js';
import { orphanKeys, uploadedBlob, visibleWithPages } from '../assets/index.js';
import { memberCan } from '../identity/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { departedAssets, eraseDate } from './departed.js';
import {
  type BuildExportJob,
  type BuildPartJob,
  EXPORT_ANNOUNCE,
  EXPORT_ANNOUNCE_RETRY,
  EXPORT_BUILD_LARGE,
  EXPORT_KEEP_DAYS,
  PART_RETRY,
  partKey,
} from './export-limits.js';
import { type ArchiveKind, releaseParts } from './export-view.js';
import { sidecarName } from './part-plan.js';
import { type Sidecar, sidecars } from './sidecar.js';
import { entryTime } from './zip-entries.js';
import { Cancelled, Expired, StorageFailure, ZipUpload, openSource } from './zip-upload.js';

/** Progress is written, and cancellation checked, every this many files. */
const STEP = 10;
const DAY_MS = 86_400_000;

interface Source {
  id: string;
  sortAt: string | null;
  createdAt: Date | string;
  storageKey: string;
}

interface Start {
  kind: ArchiveKind;
  assetIds: string[];
  entryNames: string[];
  /** Files handled, and left out, in the parts already finished. */
  doneBefore: number;
  skippedBefore: number;
}

/**
 * Builds one part of an archive export (A10b): the originals planned for it that its requester
 * still has a right to, each with its metadata beside it. Finishing a part queues the next in the
 * same transaction, so other people's exports get their turn between parts, and a retry repeats
 * one part only. Transactions lock the export first, then its part.
 */
@Injectable()
export class BuildPart {
  private readonly logger = new Logger(BuildPart.name);

  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async run(job: BuildPartJob, attempt: JobAttempt): Promise<void> {
    const ctx: FamilyContext = { familyId: job.familyId, userId: job.userId };
    try {
      await this.build(ctx, job, attempt.signal);
    } catch (error) {
      if (error instanceof Cancelled) return;
      if (attempt.retryCount < attempt.retryLimit) throw error;
      this.logger.warn(`Export ${job.exportId}, part ${job.part}: ${(error as Error).message}`);
      const code = error instanceof StorageFailure ? 'STORAGE_FAILED' : 'PROCESSING_FAILED';
      await this.familyDb.run(ctx, (trx) => fail(trx, ctx, job.exportId, code));
    }
  }

  private async build(
    ctx: FamilyContext,
    job: BuildPartJob,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const key = partKey(ctx.familyId, job.exportId, job.part, randomUUID());
    const start = await this.familyDb.run(ctx, (trx) => this.start(trx, ctx, job, key));
    if (!start) return;
    const { sources, meta } = await this.familyDb.run(ctx, async (trx) => {
      const found = await readable(trx, ctx, start);
      const ids = [...found.keys()];
      return { sources: found, meta: await sidecars(trx, ctx, start.kind, ids) };
    });

    const zip = new ZipUpload(this.storage, key);
    let done = 0;
    let skipped = 0;
    const progress = () =>
      this.progress(ctx, job, key, {
        done: start.doneBefore + done,
        skipped: start.skippedBefore + skipped,
      });
    try {
      for (const [index, id] of start.assetIds.entries()) {
        if (signal?.aborted) throw new Expired();
        const source = sources.get(id);
        const added =
          source !== undefined &&
          (await this.add(zip, source, start.entryNames[index]!, meta.get(id)!));
        if (!added) skipped++;
        done++;
        if (done % STEP === 0) await progress();
      }
      await progress();
      const { size } = await zip.finish();
      await this.familyDb.run(ctx, (trx) =>
        this.finish(trx, ctx, job, key, start.kind, { size, skipped }),
      );
    } catch (error) {
      await zip.abort(error);
      throw error;
    }
  }

  /** Claims the part for this attempt; null when there is nothing (more) to build. */
  private async start(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    job: BuildPartJob,
    key: string,
  ): Promise<Start | null> {
    const row = await lockActive(trx, ctx, job.exportId);
    if (!row) return null;
    const part = await trx
      .selectFrom('exportPart')
      .select(['id', 'assetIds', 'entryNames', 'status', 'storageKey'])
      .where('exportId', '=', job.exportId)
      .where('number', '=', job.part)
      .forUpdate()
      .executeTakeFirst();
    // Ready: pg-boss delivered a finished part again; it has already queued the next.
    if (!part || part.status === 'ready') return null;
    const kind = row.kind as ArchiveKind;
    if (!(await mayExport(trx, ctx, kind))) {
      await fail(trx, ctx, job.exportId, 'NOT_A_MEMBER');
      return null;
    }
    // An earlier attempt may have died after its upload finished.
    if (part.storageKey) await orphanKeys(trx, ctx.familyId, [part.storageKey]);
    const now = new Date();
    await trx
      .updateTable('exportPart')
      .set({ status: 'building', storageKey: key, updatedAt: now })
      .where('id', '=', part.id)
      .execute();
    const before = await trx
      .selectFrom('exportPart')
      .select([
        sql<string>`coalesce(sum(cardinality(asset_ids)), 0)`.as('done'),
        sql<string>`coalesce(sum(skipped), 0)`.as('skipped'),
      ])
      .where('exportId', '=', job.exportId)
      .where('status', '=', 'ready')
      .executeTakeFirstOrThrow();
    const [doneBefore, skippedBefore] = [Number(before.done), Number(before.skipped)];
    await trx
      .updateTable('export')
      .set({ status: 'building', done: doneBefore, skipped: skippedBefore, updatedAt: now })
      .where('id', '=', job.exportId)
      .execute();
    return {
      kind,
      assetIds: part.assetIds,
      entryNames: part.entryNames,
      doneBefore,
      skippedBefore,
    };
  }

  /** Adds a file and its sidecar; false when its bytes are gone. */
  private async add(
    zip: ZipUpload,
    source: Source,
    name: string,
    sidecar: Sidecar,
  ): Promise<boolean> {
    const body = await openSource(this.storage, source.storageKey);
    if (!body) return false;
    const mtime = entryTime(source.sortAt, new Date(source.createdAt));
    await zip.add(body, name, mtime);
    zip.addBuffer(Buffer.from(JSON.stringify(sidecar, null, 2)), sidecarName(name), mtime);
    return true;
  }

  /** Writes progress; an export cancelled, or a part a newer attempt took over, stops the build. */
  private async progress(
    ctx: FamilyContext,
    job: BuildPartJob,
    key: string,
    counts: { done: number; skipped: number },
  ): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      await this.hold(trx, ctx, job, key);
      await trx
        .updateTable('export')
        .set({ ...counts, updatedAt: new Date() })
        .where('id', '=', job.exportId)
        .execute();
    });
  }

  /** The part is stored: queues the next one, or, after the last, the export is ready. */
  private async finish(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    job: BuildPartJob,
    key: string,
    kind: ArchiveKind,
    result: { size: number; skipped: number },
  ): Promise<void> {
    await this.hold(trx, ctx, job, key);
    const now = new Date();
    await trx
      .updateTable('exportPart')
      .set({ ...result, status: 'ready', updatedAt: now })
      .where('exportId', '=', job.exportId)
      .where('number', '=', job.part)
      .execute();
    const next = await trx
      .selectFrom('exportPart')
      .select('number')
      .where('exportId', '=', job.exportId)
      .where('number', '=', job.part + 1)
      .executeTakeFirst();
    if (next) {
      const nextJob: BuildPartJob = { ...job, part: next.number };
      await this.jobs.send(trx, EXPORT_BUILD_LARGE, nextJob, PART_RETRY);
      return;
    }
    const { size } = await trx
      .selectFrom('exportPart')
      .select((eb) => eb.fn.sum<string>('size').as('size'))
      .where('exportId', '=', job.exportId)
      .executeTakeFirstOrThrow();
    let expiresAt = new Date(now.getTime() + EXPORT_KEEP_DAYS * DAY_MS);
    if (kind === 'departed') {
      // The copy never outlives the files: they are promised to be erased by that date.
      const erased = (await eraseDate(trx, ctx)) ?? now;
      if (erased < expiresAt) expiresAt = erased;
    }
    await trx
      .updateTable('export')
      .set({ status: 'ready', size: Number(size), readyAt: now, expiresAt, updatedAt: now })
      .where('id', '=', job.exportId)
      .execute();
    const announce: BuildExportJob = { ...ctx, exportId: job.exportId };
    await this.jobs.send(trx, EXPORT_ANNOUNCE, announce, EXPORT_ANNOUNCE_RETRY);
  }

  /** Locks the export and its part, still this attempt's; else the attempt is over. */
  private async hold(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    job: BuildPartJob,
    key: string,
  ): Promise<void> {
    const row = await lockActive(trx, ctx, job.exportId);
    const part =
      row &&
      (await trx
        .updateTable('exportPart')
        .set({ updatedAt: new Date() })
        .where('exportId', '=', job.exportId)
        .where('number', '=', job.part)
        .where('status', '=', 'building')
        .where('storageKey', '=', key)
        .returning('id')
        .executeTakeFirst());
    if (!part) throw new Cancelled();
  }
}

/** The requester's export, locked, while it is waiting or being built. */
function lockActive(trx: Transaction<DB>, ctx: FamilyContext, exportId: string) {
  return trx
    .selectFrom('export')
    .select(['id', 'kind'])
    .where('id', '=', exportId)
    .where('userId', '=', ctx.userId)
    .where('status', 'in', ['queued', 'building'])
    .forUpdate()
    .executeTakeFirst();
}

/** Asked again at every part: a role may change while a large archive is being built. */
async function mayExport(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  kind: ArchiveKind,
): Promise<boolean> {
  if (kind === 'family') return memberCan(trx, ctx.familyId, ctx.userId, 'archive', 'export');
  if (kind === 'mine') return memberCan(trx, ctx.familyId, ctx.userId, 'asset', 'read');
  return true; // `departedAssets` is the whole of what they reach.
}

/** Those of the part's files the requester still has a right to. */
async function readable(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  start: Start,
): Promise<Map<string, Source>> {
  const base = start.kind === 'departed' ? departedAssets(trx, ctx) : visibleWithPages(trx, ctx);
  let q = base
    .innerJoin('blob', (join) => join.on('blob.id', '=', uploadedBlob))
    .select(['asset.id', 'asset.sortAt', 'asset.createdAt', 'blob.storageKey'])
    .where('asset.familyId', '=', ctx.familyId)
    // A picture that became a page meanwhile is still theirs; a PDF made of pages never goes.
    .where('asset.pagesVersion', 'is', null)
    .where(sql<boolean>`asset.id = any(${start.assetIds}::uuid[])`);
  if (start.kind === 'mine') q = q.where('asset.ownerId', '=', ctx.userId);
  return new Map((await q.execute()).map((row) => [row.id, row]));
}

/** The export failed as a whole: the parts already built go too. */
async function fail(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  exportId: string,
  error: string,
): Promise<void> {
  if (!(await lockActive(trx, ctx, exportId))) return;
  await releaseParts(trx, ctx.familyId, [exportId]);
  await trx
    .updateTable('export')
    .set({ status: 'failed', error, updatedAt: new Date() })
    .where('id', '=', exportId)
    .execute();
}
