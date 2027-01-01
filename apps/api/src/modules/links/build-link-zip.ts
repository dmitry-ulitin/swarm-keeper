import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Updateable } from 'kysely';
import { type DB, FamilyDb, type FamilyContext, SYSTEM_ACTOR } from '../../database/index.js';
import { copyName } from '../assets/index.js';
import {
  Cancelled,
  EXPORT_KEEP_DAYS,
  EntryNames,
  Expired,
  ZipUpload,
  cleanName,
  entryTime,
  exportKey,
  openSource,
} from '../exports/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { guestAssets } from './guest-assets.js';
import type { LinkZipJob } from './link-zip.service.js';
import { within, zipFiles } from './zip-files.js';

/** Progress is written, and the album read again, every this many files. */
const STEP = 10;
const DAY_MS = 86_400_000;

/**
 * Builds the one ZIP of a shared album: the files of its row as friends see them, oldest first,
 * streamed into storage without compression. Every attempt starts over, and writes only while the
 * row is its own. A closed link, or a file friends no longer see, stops it and leaves no object.
 */
@Injectable()
export class BuildLinkZip {
  private readonly logger = new Logger(BuildLinkZip.name);

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async run(job: LinkZipJob, attempt: JobAttempt): Promise<void> {
    const ctx: FamilyContext = { familyId: job.familyId, userId: SYSTEM_ACTOR };
    try {
      await this.build(ctx, job.zipId, attempt.signal);
    } catch (error) {
      if (error instanceof Cancelled) return;
      if (attempt.retryCount < attempt.retryLimit) throw error;
      this.logger.warn(`Link ZIP ${job.zipId}: ${(error as Error).message}`);
      await this.fail(ctx, job.zipId);
    }
  }

  private async build(
    ctx: FamilyContext,
    zipId: string,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const key = exportKey(ctx.familyId, `link-${zipId}`, randomUUID());
    const { albumId, files } = await this.write(ctx, zipId, null, {
      status: 'building',
      done: 0,
      skipped: 0,
      storageKey: key,
    });
    const sources = await this.sources(ctx, albumId, files);

    const zip = new ZipUpload(this.storage, key);
    const names = new EntryNames();
    let skipped = 0;
    let done = 0;
    try {
      for (const source of sources) {
        if (signal?.aborted) throw new Expired();
        const body = await openSource(this.storage, source.storageKey);
        if (body) {
          const name =
            source.originalBlobId === null
              ? source.originalName
              : copyName(source.originalName, source.mime);
          await zip.add(
            body,
            names.take(cleanName(name)),
            entryTime(source.sortAt, new Date(source.createdAt)),
          );
        } else {
          skipped++;
        }
        done++;
        if (done % STEP === 0) await this.write(ctx, zipId, key, { done, skipped });
      }
      await this.write(ctx, zipId, key, { done, skipped });
      const { size } = await zip.finish();
      const now = new Date();
      await this.write(ctx, zipId, key, {
        status: 'ready',
        size,
        readyAt: now,
        expiresAt: new Date(now.getTime() + EXPORT_KEEP_DAYS * DAY_MS),
      });
    } catch (error) {
      await zip.abort(error);
      throw error;
    }
  }

  /**
   * Writes `values` to the row while it is this attempt's: waiting or being built when it starts
   * (`held` is null), else being built under the key `held`. With a file friends no longer see the
   * row becomes `outdated` instead. Either way of not writing `values` is `Cancelled`.
   */
  private async write(
    ctx: FamilyContext,
    zipId: string,
    held: string | null,
    values: Updateable<DB['albumLinkZip']>,
  ): Promise<{ albumId: string; files: string[] }> {
    const row = await this.familyDb.run(ctx, async (trx) => {
      const found = await trx
        .selectFrom('albumLinkZip')
        .innerJoin('albumLink', 'albumLink.id', 'albumLinkZip.linkId')
        .select(['albumLink.albumId', 'albumLinkZip.files'])
        .where('albumLinkZip.id', '=', zipId)
        .executeTakeFirst();
      if (!found) return null;
      const current = await zipFiles(trx, found.albumId);
      const seen = within(found.files, current.files);
      let update = trx
        .updateTable('albumLinkZip')
        .set({ ...(seen ? values : { status: 'outdated' }), updatedAt: new Date() })
        .where('id', '=', zipId);
      update =
        held === null
          ? update.where('status', 'in', ['queued', 'building'])
          : update.where('status', '=', 'building').where('storageKey', '=', held);
      const written = await update.returning('id').executeTakeFirst();
      return written && seen ? found : null;
    });
    if (!row) throw new Cancelled();
    return row;
  }

  /** What is packed of the row's `files`: the files shown, oldest first. */
  private async sources(ctx: FamilyContext, albumId: string, files: string[]) {
    const wanted = new Set(files);
    const rows = await this.familyDb.run(ctx, (trx) =>
      guestAssets(trx, albumId)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select([
          'asset.id',
          'asset.blobId',
          'asset.originalName',
          'asset.originalBlobId',
          'asset.sortAt',
          'asset.createdAt',
          'blob.storageKey',
          'blob.mime',
        ])
        .orderBy('asset.sortAt', 'asc')
        .orderBy('asset.id', 'asc')
        .execute(),
    );
    return rows.filter((row) => wanted.has(`${row.id}:${row.blobId}`));
  }

  private async fail(ctx: FamilyContext, zipId: string): Promise<void> {
    await this.familyDb.run(ctx, (trx) =>
      trx
        .updateTable('albumLinkZip')
        .set({ status: 'failed', updatedAt: new Date() })
        .where('id', '=', zipId)
        .where('status', 'in', ['queued', 'building'])
        .execute(),
    );
  }
}
