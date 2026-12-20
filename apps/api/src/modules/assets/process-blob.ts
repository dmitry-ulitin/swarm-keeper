import { createWriteStream } from 'node:fs';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, derivativeKey } from '../storage/index.js';
import { DERIVATIVE_MIME, upsertDerivative } from './derivative-rows.js';
import { type ProcessBlobJob, TRANSCODE_RETRY, TRANSCODE_VIDEO } from './jobs.js';
import { type Rendered, MediaError, renderDerivatives } from './media/derivatives.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, type HeifDecoder, SNIFF_BYTES, isHeif } from './media/heif-decoder.js';
import { type MediaMeta, emptyMeta, extractEmbeddedJpeg, readMetadata } from './media/metadata.js';
import { PDF_RENDERER, type PdfRenderer } from './media/pdf-renderer.js';
import { renderPoster } from './media/poster.js';
import { orphanKeys } from './trash/purge.service.js';

/** exiftool's FileType for camera RAW: previews come from the JPEG the file embeds. */
const RAW_TYPES = new Set([
  'DNG',
  'CR2',
  'CR3',
  'NEF',
  'NRW',
  'ARW',
  'SR2',
  'RAF',
  'ORF',
  'RW2',
  'PEF',
]);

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
    if (isHeif(mime, await head(path))) {
      return renderDerivatives({ raw: await this.heif.decode(await readFile(path)) });
    }
    if (meta.fileType !== null && RAW_TYPES.has(meta.fileType)) {
      const jpeg = join(dir, 'embedded.jpg');
      if (!(await extractEmbeddedJpeg(this.exif.exiftool, path, jpeg))) {
        throw new MediaError('UNSUPPORTED_FORMAT');
      }
      await this.orientLike(jpeg, meta.orientation);
      const rendered = await renderDerivatives({ path: jpeg });
      // The embedded JPEG is smaller than the RAW: the blob keeps the RAW's displayed size.
      return meta.width && meta.height
        ? { ...rendered, width: meta.width, height: meta.height }
        : rendered;
    }
    return renderDerivatives({ path });
  }

  /** A video keeps the size its metadata gives (the frame's, when it gives none). */
  private async poster(path: string, meta: MediaMeta, dir: string): Promise<Rendered> {
    const rendered = await renderPoster(path, meta.durationMs, dir);
    return meta.width && meta.height
      ? { ...rendered, width: meta.width, height: meta.height }
      : rendered;
  }

  /**
   * Cameras tag the RAW with how it was held and usually leave its embedded JPEG untagged:
   * the RAW's orientation goes onto the JPEG unless the JPEG states its own.
   */
  private async orientLike(jpeg: string, orientation: number | null): Promise<void> {
    if (orientation === null || orientation === 1) {
      return;
    }
    const own = (await this.exif.exiftool.read(jpeg)).Orientation;
    if (typeof own === 'number' && own !== 1) {
      return;
    }
    await this.exif.exiftool.write(jpeg, { Orientation: orientation } as never, {
      writeArgs: ['-overwrite_original', '-n'],
    });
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

/** The first bytes of a file, for format sniffing. */
async function head(path: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const buffer = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
