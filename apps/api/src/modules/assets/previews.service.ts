import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { contentDisposition, copyName } from './content-disposition.js';
import { isUuid } from './ids.js';
import { IMMUTABLE, URL_SECONDS, presignPicture } from './preview-redirect.js';
import { pdfState } from './pdf-request.js';
import { uploadedBlob } from './picture-edits.js';
import { deleteRights } from './trash/rights.js';
import { inTrash } from './trash/trash.service.js';
import { visibleWithPages } from './visibility.js';
import type { DerivativeKind } from './media/derivatives.js';

/** A video's URL outlives a long film watched with pauses. */
const VIDEO_URL_SECONDS = 6 * 60 * 60;

const notFound = (code: string) => new NotFoundException({ code, params: {} });

/** `visibleWithPages`, or another rule of who may see, narrowed to one asset. */
export type AssetQuery = ReturnType<typeof visibleWithPages>;

/** Whether the 720p rendition of a video can be played. */
export const videoState = (row: {
  rendition: string | null;
  videoError: string | null;
  status: string;
}): 'processing' | 'ready' | 'failed' => {
  if (row.rendition !== null) return 'ready';
  return row.videoError !== null || row.status === 'failed' ? 'failed' : 'processing';
};

const derivativeRow = (q: AssetQuery, kind: DerivativeKind) =>
  q
    .leftJoin('blobDerivative', (join) =>
      join.onRef('blobDerivative.blobId', '=', 'asset.blobId').on('blobDerivative.kind', '=', kind),
    )
    .select(['asset.status', 'blobDerivative.storageKey'])
    .executeTakeFirst();

function presignDerivative(
  storage: BlobStorage,
  row: Awaited<ReturnType<typeof derivativeRow>>,
): Promise<string> {
  if (!row) {
    throw notFound('NOT_FOUND');
  }
  if (row.storageKey) {
    return presignPicture(storage, row.storageKey);
  }
  throw notFound(row.status === 'processing' ? 'PREVIEW_NOT_READY' : 'PREVIEW_UNAVAILABLE');
}

/** A preview or thumbnail of the asset `q` finds. */
export async function derivativeUrl(
  storage: BlobStorage,
  q: AssetQuery,
  kind: DerivativeKind,
): Promise<string> {
  return presignDerivative(storage, await derivativeRow(q, kind));
}

async function downloadUrl(
  storage: BlobStorage,
  q: AssetQuery,
  which: 'uploaded' | 'shown',
  inline = false,
): Promise<string> {
  const row = await q
    .innerJoin('blob', (join) =>
      which === 'shown'
        ? join.onRef('blob.id', '=', 'asset.blobId')
        : join.on('blob.id', '=', uploadedBlob),
    )
    .leftJoin('documentMeta', 'documentMeta.assetId', 'asset.id')
    .select(['blob.storageKey', 'blob.mime', 'asset.originalName', 'asset.originalBlobId'])
    .select([pdfState.as('pdf'), 'documentMeta.title'])
    .executeTakeFirst();
  if (!row) {
    throw notFound('NOT_FOUND');
  }
  if (row.pdf !== null && row.pdf !== 'ready') {
    throw notFound('PDF_NOT_READY');
  }
  const uploaded =
    which === 'shown' && row.originalBlobId !== null
      ? copyName(row.originalName, row.mime)
      : row.originalName;
  return storage.presignGet(row.storageKey, {
    expiresIn: URL_SECONDS,
    contentType: row.mime,
    contentDisposition: contentDisposition(
      // Nobody uploaded a PDF made of pages: it is called what the document is.
      row.pdf === null ? uploaded : `${row.title}.pdf`,
      inline && row.mime === 'application/pdf' ? 'inline' : 'attachment',
    ),
  });
}

/** The file the asset `q` finds shows, as a download: its corrected copy, or else the original. */
export const shownFileUrl = (storage: BlobStorage, q: AssetQuery): Promise<string> =>
  downloadUrl(storage, q, 'shown');

/** The 720p rendition of the video `q` finds. */
export async function videoUrl(storage: BlobStorage, q: AssetQuery): Promise<string> {
  const row = await q
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .leftJoin('blobDerivative', (join) =>
      join
        .onRef('blobDerivative.blobId', '=', 'asset.blobId')
        .on('blobDerivative.kind', '=', 'video_720'),
    )
    .select(['asset.kind', 'asset.status', 'blob.videoError', 'blobDerivative.storageKey'])
    .executeTakeFirst();
  if (!row) {
    throw notFound('NOT_FOUND');
  }
  if (row.kind !== 'video') {
    throw notFound('NOT_A_VIDEO');
  }
  if (row.storageKey) {
    return storage.presignGet(row.storageKey, {
      expiresIn: VIDEO_URL_SECONDS,
      contentType: 'video/mp4',
      cacheControl: IMMUTABLE,
    });
  }
  const state = videoState({ ...row, rendition: null });
  throw notFound(state === 'failed' ? 'VIDEO_UNAVAILABLE' : 'VIDEO_NOT_READY');
}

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
      const one = (q: AssetQuery) => q.where('asset.id', '=', assetId);
      const live = await derivativeRow(one(visibleWithPages(trx, ctx)), kind);
      if (live || !kind.startsWith('thumb_')) return live;
      // The Trash screen shows thumbnails of what the caller may restore.
      const { others } = await deleteRights(trx, ctx);
      return derivativeRow(one(inTrash(trx, ctx, others)), kind);
    });
    return presignDerivative(this.storage, row);
  }

  /**
   * The original, saved under its original name. `inline` opens a PDF in the browser's own
   * viewer; anything else always downloads, so a mislabelled upload is never rendered.
   */
  original(ctx: FamilyContext, assetId: string, inline = false): Promise<string> {
    return this.download(ctx, assetId, 'uploaded', inline);
  }

  /** The file the asset shows, at full size: its corrected copy, or else the original. */
  file(ctx: FamilyContext, assetId: string): Promise<string> {
    return this.download(ctx, assetId, 'shown');
  }

  private async download(
    ctx: FamilyContext,
    assetId: string,
    which: 'uploaded' | 'shown',
    inline = false,
  ): Promise<string> {
    if (!isUuid(assetId)) {
      throw notFound('NOT_FOUND');
    }
    return this.familyDb.run(ctx, (trx) =>
      downloadUrl(
        this.storage,
        visibleWithPages(trx, ctx).where('asset.id', '=', assetId),
        which,
        inline,
      ),
    );
  }

  /** The 720p rendition the viewer plays; S3 serves its byte ranges, so seeking works. */
  async video(ctx: FamilyContext, assetId: string): Promise<string> {
    if (!isUuid(assetId)) {
      throw notFound('NOT_FOUND');
    }
    return this.familyDb.run(ctx, (trx) =>
      videoUrl(this.storage, visibleWithPages(trx, ctx).where('asset.id', '=', assetId)),
    );
  }
}
