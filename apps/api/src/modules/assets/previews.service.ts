import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { isUuid } from './ids.js';
import { visibleAssets } from './visibility.js';
import type { DerivativeKind } from './media/derivatives.js';

/** Presigned URLs live an hour; the redirect to one is cached for less, so it never goes stale. */
const URL_SECONDS = 60 * 60;
/** Derivative bytes never change under their key: the browser may keep them for good. */
const IMMUTABLE = 'private, max-age=31536000, immutable';

const notFound = (code: string) => new NotFoundException({ code, params: {} });

/** Where a preview of an asset the caller can see lives, as a short-lived presigned URL. */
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
    const row = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .leftJoin('blobDerivative', (join) =>
          join
            .onRef('blobDerivative.blobId', '=', 'asset.blobId')
            .on('blobDerivative.kind', '=', kind),
        )
        .select(['asset.status', 'blobDerivative.storageKey'])
        .where('asset.id', '=', assetId)
        .executeTakeFirst(),
    );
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
}
