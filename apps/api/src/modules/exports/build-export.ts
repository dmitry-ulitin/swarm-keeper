import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import yazl from 'yazl';
import { FamilyDb, type FamilyContext } from '../../database/index.js';
import {
  ExifToolHost,
  HEIF_DECODER,
  type HeifDecoder,
  printJpeg,
  visibleAssets,
} from '../assets/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, isMissing } from '../storage/index.js';
import { type BuildExportJob, EXPORT_KEEP_DAYS, exportKey } from './export-limits.js';
import { EntryNames, cleanName, entryTime, jpegName } from './zip-entries.js';

/** Progress is written, and cancellation checked, every this many files. */
const STEP = 10;
const DAY_MS = 86_400_000;

/** A storage call failed: the export fails with STORAGE_FAILED on its last attempt. */
class StorageFailure extends Error {
  constructor(override readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * The requester cancelled (or deleted) the export while it was being built, or a newer attempt
 * took it over: this attempt stops and removes only its own object.
 */
class Cancelled extends Error {}

/** pg-boss gave up on this attempt (it expired): it stops between files like a failure. */
class Expired extends Error {
  constructor() {
    super('the job expired');
  }
}

interface Source {
  id: string;
  originalName: string;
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

    const sources = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select([
          'asset.id',
          'asset.originalName',
          'asset.sortAt',
          'asset.createdAt',
          'blob.storageKey',
          'blob.mime',
        ])
        .where('asset.familyId', '=', ctx.familyId)
        .where(sql<boolean>`asset.id = any(${start.assetIds}::uuid[])`)
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .execute(),
    );

    const zip = new yazl.ZipFile();
    // Destroying the output with an error (below) must never be an uncaught 'error' event, which
    // ends the process: storage that already failed has stopped listening.
    (zip.outputStream as unknown as Readable).on('error', () => undefined);
    const upload = this.storage
      .putStream(key, zip.outputStream as unknown as Readable, 'application/zip')
      .catch((error: unknown) => {
        throw new StorageFailure(error);
      });
    // A failed or cancelled build destroys the stream: the upload is aborted, never completed.
    upload.catch(() => undefined);
    // Storage that stops reading stops the files too: every wait on a file also ends when the
    // upload fails, or the attempt would hang with a paused source.
    const uploadFailed = upload.then(
      () => new Promise<never>(() => undefined),
      (error: unknown) => {
        throw error;
      },
    );
    uploadFailed.catch(() => undefined);
    const names = new EntryNames();
    let skipped = start.assetIds.length - sources.length;
    let keptOriginal = 0;
    let done = skipped;
    const work = await mkdtemp(join(tmpdir(), 'export-'));
    try {
      for (const source of sources) {
        if (signal?.aborted) throw new Expired();
        const added = await this.add(
          zip,
          names,
          source,
          start.format === 'jpeg',
          work,
          uploadFailed,
        );
        if (added === 'missing') skipped++;
        if (added === 'kept') keptOriginal++;
        done++;
        if (done % STEP === 0) {
          await this.progress(ctx, exportId, key, { done, skipped, keptOriginal });
        }
      }
      await this.progress(ctx, exportId, key, { done, skipped, keptOriginal });
      zip.end();
      const { size } = await upload;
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
      (zip.outputStream as unknown as Readable).destroy(
        error instanceof Error ? error : new Error(String(error)),
      );
      await upload.catch(() => undefined);
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** Adds one asset; `missing` when its bytes are gone, `kept` when it could not be converted. */
  private async add(
    zip: yazl.ZipFile,
    names: EntryNames,
    source: Source,
    jpeg: boolean,
    work: string,
    uploadFailed: Promise<never>,
  ): Promise<'added' | 'missing' | 'kept'> {
    let body: Readable;
    try {
      body = await this.storage.read(source.storageKey);
    } catch (error) {
      if (isMissing(error)) return 'missing';
      throw new StorageFailure(error);
    }
    const name = cleanName(source.originalName);
    const options = {
      compress: false,
      mtime: entryTime(source.sortAt, new Date(source.createdAt)),
    };
    const convertible = jpeg && source.mime.startsWith('image/');
    if (!convertible) {
      zip.addReadStream(body, names.take(name), options);
      await this.drained(body, uploadFailed);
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
      const stream = createReadStream(path);
      zip.addReadStream(stream, names.take(entry), options);
      await this.drained(stream, uploadFailed);
      return result;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Waits until the ZIP has read `source`; a failed upload ends the wait, and the source. */
  private async drained(source: Readable, uploadFailed: Promise<never>): Promise<void> {
    try {
      await Promise.race([finished(source), uploadFailed]);
    } catch (error) {
      source.destroy();
      if (error instanceof StorageFailure) throw error;
      throw new StorageFailure(error);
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
