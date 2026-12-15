import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, derivativeKey, videoKey } from '../storage/index.js';
import { DERIVATIVE_MIME, upsertDerivative } from './derivative-rows.js';
import { lockBlobOrOrphan } from './trash/purge.service.js';
import type { TranscodeVideoJob } from './jobs.js';
import { MediaError } from './media/derivatives.js';
import { renderPoster } from './media/poster.js';
import { extractPoster, renditionSize, transcode720 } from './media/video.js';

type Ctx = { familyId: string; userId: string };

/**
 * The 720p rendition of a ready video blob (`video_720`), and its poster first when it has none
 * (videos processed before A4). Only adds derivatives: the blob's status, metadata and assets stay
 * as they are. A video ffmpeg cannot decode records the rendition's failure (`blob.video_error`)
 * instead of failing the asset; other errors are retried, and the last attempt records
 * PROCESSING_FAILED. Idempotent: what exists is skipped, and keys are fixed.
 */
@Injectable()
export class TranscodeVideo {
  private readonly logger = new Logger('TranscodeVideo');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async run(job: TranscodeVideoJob, attempt?: JobAttempt): Promise<void> {
    const ctx = { familyId: job.familyId, userId: SYSTEM_ACTOR };
    try {
      await this.transcode(ctx, job.blobId);
    } catch (error) {
      if (error instanceof MediaError) {
        this.logger.warn(`Blob ${job.blobId}: rendition ${error.code}`);
        return this.recordError(ctx, job.blobId, error.code);
      }
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Blob ${job.blobId}: giving up: ${(error as Error).message}`);
      await this.recordError(ctx, job.blobId, 'PROCESSING_FAILED');
    }
  }

  private async transcode(ctx: Ctx, blobId: string): Promise<void> {
    const found = await this.familyDb.run(ctx, async (trx) => ({
      blob: await trx
        .selectFrom('blob')
        .select(['mime', 'storageKey', 'processingStatus', 'width', 'height', 'durationMs'])
        .select('videoError')
        .where('id', '=', blobId)
        .executeTakeFirst(),
      kinds: (
        await trx.selectFrom('blobDerivative').select('kind').where('blobId', '=', blobId).execute()
      ).map((d) => d.kind),
    }));
    const { blob, kinds } = found;
    if (
      !blob ||
      blob.processingStatus !== 'ready' ||
      !blob.mime.startsWith('video/') ||
      blob.videoError !== null
    ) {
      return;
    }
    const needsPoster = !kinds.includes('thumb_256');
    const needsVideo = !kinds.includes('video_720');
    if (!needsPoster && !needsVideo) {
      return;
    }
    const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-transcode-'));
    try {
      const original = join(dir, 'original');
      await pipeline(await this.storage.read(blob.storageKey), createWriteStream(original));
      if (needsPoster) {
        await this.addPoster(ctx, blobId, original, blob.durationMs, dir);
      }
      if (needsVideo) {
        const shown =
          blob.width && blob.height
            ? { width: blob.width, height: blob.height }
            : await frameSize(original, blob.durationMs, dir);
        const size = renditionSize(shown.width, shown.height);
        const output = join(dir, 'video_720.mp4');
        await transcode720(original, output, size);
        const key = videoKey(ctx.familyId, blobId);
        const stored = await this.storage.putStream(key, createReadStream(output), 'video/mp4');
        await this.familyDb.run(ctx, async (trx) => {
          if (!(await lockBlobOrOrphan(trx, ctx.familyId, blobId, [key]))) return;
          await upsertDerivative(trx, ctx.familyId, blobId, {
            kind: 'video_720',
            storageKey: key,
            mime: 'video/mp4',
            size: stored.size,
            ...size,
          });
          await trx
            .updateTable('blob')
            .set({ videoError: null })
            .where('id', '=', blobId)
            .execute();
        });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async addPoster(
    ctx: Ctx,
    blobId: string,
    original: string,
    durationMs: number | null,
    dir: string,
  ): Promise<void> {
    const rendered = await renderPoster(original, durationMs, dir);
    for (const d of rendered.derivatives) {
      await this.storage.put(derivativeKey(ctx.familyId, blobId, d.kind), d.bytes, DERIVATIVE_MIME);
    }
    await this.familyDb.run(ctx, async (trx) => {
      const keys = rendered.derivatives.map((d) => derivativeKey(ctx.familyId, blobId, d.kind));
      if (!(await lockBlobOrOrphan(trx, ctx.familyId, blobId, keys))) return;
      for (const d of rendered.derivatives) {
        await upsertDerivative(trx, ctx.familyId, blobId, {
          kind: d.kind,
          storageKey: derivativeKey(ctx.familyId, blobId, d.kind),
          mime: DERIVATIVE_MIME,
          size: d.bytes.length,
          width: d.width,
          height: d.height,
        });
      }
    });
  }

  private async recordError(
    ctx: Ctx,
    blobId: string,
    code: MediaError['code'] | 'PROCESSING_FAILED',
  ): Promise<void> {
    // UNSUPPORTED_FORMAT never comes from ffmpeg; recorded as unreadable all the same.
    const videoError = code === 'PROCESSING_FAILED' ? code : 'CORRUPT_FILE';
    await this.familyDb.run(ctx, (trx) =>
      trx.updateTable('blob').set({ videoError }).where('id', '=', blobId).execute(),
    );
  }
}

/** The displayed size of a video whose metadata gave none: that of an upright frame. */
async function frameSize(
  video: string,
  durationMs: number | null,
  dir: string,
): Promise<{ width: number; height: number }> {
  const frame = join(dir, 'size.png');
  await extractPoster(video, frame, durationMs);
  const { width, height } = await sharp(frame).metadata();
  return { width, height };
}
