import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { FamilyDb, type FamilyContext } from '../../database/index.js';
import {
  ExifToolHost,
  HEIF_DECODER,
  type HeifDecoder,
  copyName,
  printJpeg,
  uploadedBlob,
  visibleAssets,
  jpegName,
} from '../assets/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { type BuildExportJob, EXPORT_KEEP_DAYS, exportKey } from './export-limits.js';
import { EntryNames, cleanName, entryTime } from './zip-entries.js';
import { Cancelled, Expired, StorageFailure, ZipUpload, openSource } from './zip-upload.js';

/** Progress is written, and cancellation checked, every this many files. */
const STEP = 10;
const DAY_MS = 86_400_000;

interface Source {
  id: string;
  originalName: string;
  /** Not null: the picture shown is a corrected copy of this file. */
  originalBlobId: string | null;
  sortAt: string | null;
  createdAt: Date | string;
  storageKey: string;
  mime: string;
}

/**
 * Builds one ZIP download (A10a) as its requester: the assets they still see, in timeline order,
 * originals or JPEG for printing, streamed into storage without compression. Every attempt
 * starts over; a cancel stops it between files and leaves no object.
 */
@Injectable()
export class BuildExport {
  private readonly logger = new Logger(BuildExport.name);

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly exif: ExifToolHost,
    @Inject(HEIF_DECODER) private readonly heif: HeifDecoder,
  ) {}

  async run(job: BuildExportJob, attempt: JobAttempt): Promise<void> {
    const ctx: FamilyContext = { familyId: job.familyId, userId: job.userId };
    try {
      await this.build(ctx, job.exportId, attempt.signal);
    } catch (error) {
      if (error instanceof Cancelled) return;
      if (attempt.retryCount < attempt.retryLimit) throw error;
      this.logger.warn(`Export ${job.exportId}: ${(error as Error).message}`);
      await this.fail(
        ctx,
        job.exportId,
        error instanceof StorageFailure ? 'STORAGE_FAILED' : 'PROCESSING_FAILED',
      );
    }
  }

  private async build(
    ctx: FamilyContext,
    exportId: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const key = exportKey(ctx.familyId, exportId, randomUUID());
    const start = await this.familyDb.run(ctx, async (trx) => {
      const member = await trx
        .selectFrom('member')
        .select('id')
        .where('organizationId', '=', ctx.familyId)
        .where('userId', '=', ctx.userId)
        .executeTakeFirst();
      const row = await trx
        .updateTable('export')
        .set({
          status: 'building',
          done: 0,
          skipped: 0,
          keptOriginal: 0,
          storageKey: key,
          updatedAt: new Date(),
        })
        .where('id', '=', exportId)
        .where('userId', '=', ctx.userId)
        .where('status', 'in', ['queued', 'building'])
        .returning(['assetIds', 'format', 'total'])
        .executeTakeFirst();
      return row ? { ...row, member: member !== undefined } : null;
    });
    if (!start) return;
    if (!start.member) {
      await this.fail(ctx, exportId, 'NOT_A_MEMBER');
      return;
    }

    const jpeg = start.format === 'jpeg';
    const sources = await this.sources(ctx, start.assetIds, jpeg);

    const zip = new ZipUpload(this.storage, key);
    const names = new EntryNames();
    let skipped = start.assetIds.length - sources.length;
    let keptOriginal = 0;
    let done = skipped;
    const work = await mkdtemp(join(tmpdir(), 'export-'));
    try {
      for (const source of sources) {
        if (signal?.aborted) throw new Expired();
        let added = await this.add(zip, names, source, jpeg, work);
        if (added === 'missing' && jpeg) {
          // Its copy may have been replaced since the list was read: the one shown now, then.
          const [now] = await this.sources(ctx, [source.id], jpeg);
          if (now) added = await this.add(zip, names, now, jpeg, work);
        }
        if (added === 'missing') skipped++;
        if (added === 'kept') keptOriginal++;
        done++;
        if (done % STEP === 0) {
          await this.progress(ctx, exportId, key, { done, skipped, keptOriginal });
        }
      }
      await this.progress(ctx, exportId, key, { done, skipped, keptOriginal });
      const { size } = await zip.finish();
      const ready = await this.familyDb.run(ctx, async (trx) => {
        const now = new Date();
        const row = await trx
          .updateTable('export')
          .set({
            status: 'ready',
            size,
            readyAt: now,
            expiresAt: new Date(now.getTime() + EXPORT_KEEP_DAYS * DAY_MS),
            updatedAt: now,
          })
          .where('id', '=', exportId)
          .where('status', '=', 'building')
          .where('storageKey', '=', key)
          .returning('id')
          .executeTakeFirst();
        return row !== undefined;
      });
      // Cancelled (or taken over) at the very end: this attempt's ZIP goes too.
      if (!ready) await this.storage.delete(key);
    } catch (error) {
      await zip.abort(error);
      throw error;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /**
   * What is packed of these assets, in timeline order: the uploaded files, or for JPEG the pictures
   * the archive shows, corrected copies among them (A8c).
   */
  private sources(ctx: FamilyContext, assetIds: string[], jpeg: boolean): Promise<Source[]> {
    return this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('blob', (join) =>
          jpeg ? join.onRef('blob.id', '=', 'asset.blobId') : join.on('blob.id', '=', uploadedBlob),
        )
        .select([
          'asset.id',
          'asset.originalName',
          'asset.originalBlobId',
          'asset.sortAt',
          'asset.createdAt',
          'blob.storageKey',
          'blob.mime',
        ])
        .where('asset.familyId', '=', ctx.familyId)
        .where(sql<boolean>`asset.id = any(${assetIds}::uuid[])`)
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .execute(),
    );
  }

  /** Adds one asset; `missing` when its bytes are gone, `kept` when it could not be converted. */
  private async add(
    zip: ZipUpload,
    names: EntryNames,
    source: Source,
    jpeg: boolean,
    work: string,
  ): Promise<'added' | 'missing' | 'kept'> {
    const body = await openSource(this.storage, source.storageKey);
    if (!body) return 'missing';
    const corrected = jpeg && source.originalBlobId !== null;
    const name = cleanName(
      corrected ? copyName(source.originalName, source.mime) : source.originalName,
    );
    const mtime = entryTime(source.sortAt, new Date(source.createdAt));
    const convertible = jpeg && source.mime.startsWith('image/');
    if (!convertible) {
      await zip.add(body, names.take(name), mtime);
      return 'added';
    }
    const dir = await mkdtemp(join(work, 'f-'));
    try {
      const original = join(dir, 'original');
      await pipeline(body, createWriteStream(original)).catch((error: unknown) => {
        throw new StorageFailure(error);
      });
      let path = original;
      let entry = name;
      let result: 'added' | 'kept' = 'added';
      try {
        const out = await printJpeg(
          this.exif.exiftool,
          this.heif,
          { path: original, mime: source.mime },
          dir,
        );
        if (out.converted) {
          path = out.path;
          entry = jpegName(name);
        }
      } catch (error) {
        this.logger.warn(`Asset ${source.id} kept as original: ${(error as Error).message}`);
        result = 'kept';
      }
      await zip.add(createReadStream(path), names.take(entry), mtime);
      return result;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Writes progress; a cancelled export, or one a newer attempt took over, stops the build. */
  private async progress(
    ctx: FamilyContext,
    exportId: string,
    key: string,
    p: { done: number; skipped: number; keptOriginal: number },
  ): Promise<void> {
    const row = await this.familyDb.run(ctx, (trx) =>
      trx
        .updateTable('export')
        .set({ ...p, updatedAt: new Date() })
        .where('id', '=', exportId)
        .where('status', '=', 'building')
        .where('storageKey', '=', key)
        .returning('id')
        .executeTakeFirst(),
    );
    if (!row) throw new Cancelled();
  }

  private async fail(ctx: FamilyContext, exportId: string, error: string): Promise<void> {
    await this.familyDb.run(ctx, (trx) =>
      trx
        .updateTable('export')
        .set({ status: 'failed', error, updatedAt: new Date() })
        .where('id', '=', exportId)
        .where('status', 'in', ['queued', 'building'])
        .execute(),
    );
  }
}
