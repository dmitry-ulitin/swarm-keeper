import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, derivativeKey } from '../storage/index.js';
import { DERIVATIVE_MIME, upsertDerivative } from './derivative-rows.js';
import { requestFaces } from './face-request.js';
import { type ProcessBlobJob, TRANSCODE_RETRY, TRANSCODE_VIDEO } from './jobs.js';
import { type Rendered, MediaError, renderDerivatives } from './media/derivatives.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, type HeifDecoder } from './media/heif-decoder.js';
import { type MediaMeta, emptyMeta, readMetadata } from './media/metadata.js';
import { PDF_RENDERER, type PdfRenderer } from './media/pdf-renderer.js';
import { renderPoster } from './media/poster.js';
import { isRaw, uprightSource } from './media/upright-source.js';
import { requestPlaces } from './place-request.js';
import { requestText } from './text-request.js';
import { orphanKeys } from './trash/purge.service.js';

/**
 * Processing per blob (the bytes, shared by every asset on them): metadata, previews (a video's
 * from one frame of it), and the blob and its assets settled in one transaction, which also
 * queues a video's 720p rendition (TranscodeVideo). Runs as the system actor. Idempotent: only a
 * `pending` blob is processed, and derivative keys are fixed, so a retry overwrites. A file that
 * can never be decoded fails at once (MediaError) and is not retried; anything else throws,
 * so pg-boss retries it, until the last attempt fails the blob (PROCESSING_FAILED).
 */
@Injectable()
export class ProcessBlob {
  private readonly logger = new Logger('ProcessBlob');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly exif: ExifToolHost,
    @Inject(HEIF_DECODER) private readonly heif: HeifDecoder,
    @Inject(PDF_RENDERER) private readonly pdf: PdfRenderer,
    private readonly jobs: JobsService,
  ) {}

  async run(job: ProcessBlobJob, attempt?: JobAttempt): Promise<void> {
    try {
      await this.process(job);
    } catch (error) {
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Blob ${job.blobId}: giving up: ${(error as Error).message}`);
      await this.fail(
        { familyId: job.familyId, userId: SYSTEM_ACTOR },
        job.blobId,
        'PROCESSING_FAILED',
      );
    }
  }

  private async process(job: ProcessBlobJob): Promise<void> {
    const ctx = { familyId: job.familyId, userId: SYSTEM_ACTOR };
    const blob = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select(['id', 'mime', 'storageKey', 'processingStatus'])
        .where('id', '=', job.blobId)
        .executeTakeFirst(),
    );
    if (blob?.processingStatus !== 'pending') {
      return;
    }
    const kind =
      blob.mime === 'application/pdf' ? 'pdf' : blob.mime.startsWith('video/') ? 'video' : 'photo';
    const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-process-'));
    try {
      const original = join(dir, 'original');
      await pipeline(await this.storage.read(blob.storageKey), createWriteStream(original));
      // A PDF's metadata says nothing the archive keeps: no capture time, camera or place.
      const meta =
        kind === 'pdf' ? emptyMeta() : await readMetadata(this.exif.exiftool, original, kind);
      let rendered: Rendered;
      let pageCount: number | null = null;
      try {
        if (kind === 'pdf') {
          const page = await this.pdf.firstPage(original);
          pageCount = page.pageCount;
          rendered = await renderDerivatives({ raw: page.image });
        } else {
          rendered =
            kind === 'photo'
              ? await this.render(original, blob.mime, meta, dir)
              : await this.poster(original, meta, dir);
        }
      } catch (error) {
        if (error instanceof MediaError) {
          this.logger.warn(`Blob ${blob.id}: ${error.code}`);
          return await this.fail(ctx, blob.id, error.code);
        }
        throw error;
      }
      for (const d of rendered.derivatives) {
        await this.storage.put(
          derivativeKey(job.familyId, blob.id, d.kind),
          d.bytes,
          DERIVATIVE_MIME,
        );
      }
      await this.settle(ctx, blob.id, meta, rendered, { video: kind === 'video', pageCount });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async render(
    path: string,
    mime: string,
    meta: MediaMeta,
    dir: string,
  ): Promise<Rendered> {
    const source = await uprightSource(this.exif.exiftool, this.heif, path, mime, meta, dir);
    const rendered = await renderDerivatives(source);
    // The embedded JPEG is smaller than the RAW: the blob keeps the RAW's displayed size.
    return isRaw(meta) && meta.width && meta.height
      ? { ...rendered, width: meta.width, height: meta.height }
      : rendered;
  }

  /** A video keeps the size its metadata gives (the frame's, when it gives none). */
  private async poster(path: string, meta: MediaMeta, dir: string): Promise<Rendered> {
    const rendered = await renderPoster(path, meta.durationMs, dir);
    return meta.width && meta.height
      ? { ...rendered, width: meta.width, height: meta.height }
      : rendered;
  }

  private async settle(
    ctx: { familyId: string; userId: string },
    blobId: string,
    meta: MediaMeta,
    rendered: Rendered,
    { video, pageCount }: { video: boolean; pageCount: number | null },
  ): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      const current = await trx
        .selectFrom('blob')
        .select('processingStatus')
        .where('id', '=', blobId)
        .forUpdate()
        .executeTakeFirst();
      if (!current) {
        // Deleted for good while it was processed: the previews just written go too.
        const keys = rendered.derivatives.map((d) => derivativeKey(ctx.familyId, blobId, d.kind));
        await orphanKeys(trx, ctx.familyId, keys);
        return;
      }
      if (current.processingStatus !== 'pending') {
        return; // Settled by a concurrent run.
      }
      const photoMeta = {
        cameraMake: meta.cameraMake,
        cameraModel: meta.cameraModel,
        lens: meta.lens,
        latitude: meta.latitude,
        longitude: meta.longitude,
        altitude: meta.altitude,
        orientation: meta.orientation,
        takenAtLocal: meta.takenAtLocal,
        takenAtOffset: meta.takenAtOffset,
        raw: JSON.stringify(meta.raw),
      };
      // A PDF (it has a page count) is no photo: it gets no photo_meta row.
      if (pageCount === null) {
        await trx
          .insertInto('photoMeta')
          .values({ blobId, familyId: ctx.familyId, ...photoMeta })
          .onConflict((oc) => oc.column('blobId').doUpdateSet(photoMeta))
          .execute();
      }
      if (meta.latitude !== null && meta.longitude !== null) {
        await requestPlaces(trx, this.jobs, ctx.familyId);
      }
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
      if (video) {
        await this.jobs.send(
          trx,
          TRANSCODE_VIDEO,
          { familyId: ctx.familyId, blobId },
          TRANSCODE_RETRY,
        );
      }
      await trx
        .updateTable('blob')
        .set({
          // Photos: the decoded image as displayed; the tags miss container transforms (HEIF irot).
          width: rendered.width,
          height: rendered.height,
          durationMs: meta.durationMs,
          pageCount,
          processingStatus: 'ready',
          processingError: null,
        })
        .where('id', '=', blobId)
        .execute();
      await trx
        .updateTable('asset')
        .set({
          status: 'ready',
          takenAtLocal: meta.takenAtLocal,
          takenAtOffset: meta.takenAtOffset,
          updatedAt: new Date(),
        })
        .where('blobId', '=', blobId)
        .where('status', '=', 'processing')
        .execute();
      // A document's bytes are read for search once they are ready.
      const document = await trx
        .selectFrom('asset')
        .select('id')
        .where('blobId', '=', blobId)
        .where('kind', '=', 'document')
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
      if (document) {
        await requestText(trx, this.jobs, ctx.familyId, [blobId]);
      }
      // A photo's faces are looked for on its preview; on nothing else.
      await requestFaces(trx, this.jobs, ctx.familyId, [blobId]);
    });
  }

  private async fail(
    ctx: { familyId: string; userId: string },
    blobId: string,
    code: MediaError['code'] | 'PROCESSING_FAILED',
  ): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      const failed = await trx
        .updateTable('blob')
        .set({ processingStatus: 'failed', processingError: code })
        .where('id', '=', blobId)
        .where('processingStatus', '=', 'pending')
        .returning('id')
        .executeTakeFirst();
      if (failed) {
        await trx
          .updateTable('asset')
          .set({ status: 'failed', updatedAt: new Date() })
          .where('blobId', '=', blobId)
          .where('status', '=', 'processing')
          .execute();
      }
    });
  }
}
