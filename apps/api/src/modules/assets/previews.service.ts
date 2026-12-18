import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { contentDisposition } from './content-disposition.js';
import { isUuid } from './ids.js';
import { deleteRights } from './trash/rights.js';
import { inTrash } from './trash/trash.service.js';
import { visibleAssets } from './visibility.js';
import type { DerivativeKind } from './media/derivatives.js';

/** Presigned URLs live an hour; the redirect to one is cached for less, so it never goes stale. */
const URL_SECONDS = 60 * 60;
/** A video's URL outlives a long film watched with pauses. */
const VIDEO_URL_SECONDS = 6 * 60 * 60;
/** Derivative bytes never change under their key: the browser may keep them for good. */
const IMMUTABLE = 'private, max-age=31536000, immutable';

const notFound = (code: string) => new NotFoundException({ code, params: {} });

/**
 * Where the bytes of an asset the caller can see live, as short-lived presigned URLs: previews,
 * the video rendition, and the original as a download.
 */
@Injectable()
export class PreviewsService {
  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async url(ctx: FamilyContext, assetId: string, kind: DerivativeKind): Promise<string> {
    if (!isUuid(assetId)) {
      throw notFound('NOT_FOUND');
    }
    const row = await this.familyDb.run(ctx, async (trx) => {
      const withDerivative = <Q extends ReturnType<typeof visibleAssets>>(q: Q) =>
        q
          .leftJoin('blobDerivative', (join) =>
            join
              .onRef('blobDerivative.blobId', '=', 'asset.blobId')
              .on('blobDerivative.kind', '=', kind),
          )
          .select(['asset.status', 'blobDerivative.storageKey'])
          .where('asset.id', '=', assetId)
          .executeTakeFirst();
      const live = await withDerivative(visibleAssets(trx, ctx));
      if (live || !kind.startsWith('thumb_')) return live;
      // The Trash screen shows thumbnails of what the caller may restore.
      const { others } = await deleteRights(trx, ctx);
      return withDerivative(inTrash(trx, ctx, others));
    });
    if (!row) {
      throw notFound('NOT_FOUND');
    }
    if (row.storageKey) {
      return this.storage.presignGet(row.storageKey, {
        expiresIn: URL_SECONDS,
        contentType: 'image/webp',
        cacheControl: IMMUTABLE,
      });
    }
    throw notFound(row.status === 'processing' ? 'PREVIEW_NOT_READY' : 'PREVIEW_UNAVAILABLE');
  }

  /**
   * The original, saved under its original name. `inline` opens a PDF in the browser's own
   * viewer; anything else always downloads, so a mislabelled upload is never rendered.
   */
  async original(ctx: FamilyContext, assetId: string, inline = false): Promise<string> {
    if (!isUuid(assetId)) {
      throw notFound('NOT_FOUND');
    }
    const row = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select(['blob.storageKey', 'blob.mime', 'asset.originalName'])
        .where('asset.id', '=', assetId)
        .executeTakeFirst(),
    );
    if (!row) {
      throw notFound('NOT_FOUND');
    }
    return this.storage.presignGet(row.storageKey, {
      expiresIn: URL_SECONDS,
      contentType: row.mime,
      contentDisposition: contentDisposition(
        row.originalName,
        inline && row.mime === 'application/pdf' ? 'inline' : 'attachment',
      ),
    });
  }

  /** The 720p rendition the viewer plays; S3 serves its byte ranges, so seeking works. */
  async video(ctx: FamilyContext, assetId: string): Promise<string> {
    if (!isUuid(assetId)) {
      throw notFound('NOT_FOUND');
    }
    const row = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .leftJoin('blobDerivative', (join) =>
          join
            .onRef('blobDerivative.blobId', '=', 'asset.blobId')
            .on('blobDerivative.kind', '=', 'video_720'),
        )
        .select(['asset.kind', 'asset.status', 'blob.videoError', 'blobDerivative.storageKey'])
        .where('asset.id', '=', assetId)
        .executeTakeFirst(),
    );
    if (!row) {
      throw notFound('NOT_FOUND');
    }
    if (row.kind !== 'video') {
      throw notFound('NOT_A_VIDEO');
    }
    if (row.storageKey) {
      return this.storage.presignGet(row.storageKey, {
        expiresIn: VIDEO_URL_SECONDS,
        contentType: 'video/mp4',
        cacheControl: IMMUTABLE,
      });
    }
    throw notFound(
      row.videoError !== null || row.status === 'failed' ? 'VIDEO_UNAVAILABLE' : 'VIDEO_NOT_READY',
    );
  }
}
