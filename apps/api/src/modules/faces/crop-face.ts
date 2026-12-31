import { buffer } from 'node:stream/consumers';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import sharp from 'sharp';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { type CropFaceJob, DERIVATIVE_MIME, orphanKeys } from '../assets/index.js';
import { BLOB_STORAGE, type BlobStorage, faceKey } from '../storage/index.js';
import type { RgbImage } from './engine/face-engine.js';
import type { Box } from './engine/geometry.js';

/** How much more than the face its picture shows: hair, chin and a little around. */
const AROUND = 1.6;
const PICTURE_SIDE = 256;
const WEBP_QUALITY = 80;

/** The square of a photo, in its pixels, that shows a face; inside the photo. */
export function pictureSquare(
  box: Box,
  { width, height }: { width: number; height: number },
): { left: number; top: number; side: number } {
  const longer = Math.max(box.w * width, box.h * height);
  const side = Math.max(1, Math.min(Math.round(AROUND * longer), width, height));
  const from = (centre: number, length: number) =>
    Math.min(Math.max(0, Math.round(centre - side / 2)), length - side);
  return {
    left: from((box.x + box.w / 2) * width, width),
    top: from((box.y + box.h / 2) * height, height),
    side,
  };
}

/** The picture of a face, as WebP. */
export async function facePicture(image: RgbImage, box: Box): Promise<Uint8Array> {
  const { left, top, side } = pictureSquare(box, image);
  return sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
    .extract({ left, top, width: side, height: side })
    .resize(PICTURE_SIDE, PICTURE_SIDE)
    .webp({ quality: WEBP_QUALITY })
    .toBuffer();
}

/** Where a blob's preview is: upright and in one format, whatever the original was. */
export async function previewKey(
  trx: Transaction<DB>,
  blobId: string,
): Promise<string | undefined> {
  const preview = await trx
    .selectFrom('blobDerivative')
    .select('storageKey')
    .where('blobId', '=', blobId)
    .where('kind', '=', 'preview_1440')
    .executeTakeFirst();
  return preview?.storageKey;
}

/** The pixels of a picture. */
export async function pixelsOf(picture: Uint8Array): Promise<RgbImage> {
  const { data, info } = await sharp(picture)
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * The picture of a face drawn by hand; a found one has its own from the start. Idempotent: the
 * key is the face's on this version of its photo, so a retry overwrites, and a picture cut out
 * after a turn never has the key of the one before it. Runs as the system actor.
 */
@Injectable()
export class CropFace {
  private readonly logger = new Logger('CropFace');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async run({ familyId, faceId }: CropFaceJob): Promise<void> {
    const ctx = { familyId, userId: SYSTEM_ACTOR };
    const face = await this.familyDb.run(ctx, async (trx) => {
      const row = await trx
        .selectFrom('face')
        .innerJoin('asset', 'asset.id', 'face.assetId')
        .select(['asset.blobId', 'asset.pictureVersion', 'face.x', 'face.y', 'face.w', 'face.h'])
        .where('face.id', '=', faceId)
        .where('face.source', '=', 'drawn')
        .where('face.pictureKey', 'is', null)
        .executeTakeFirst();
      return row && { ...row, preview: await previewKey(trx, row.blobId) };
    });
    if (!face) return;
    if (!face.preview) throw new Error(`Face ${faceId}: its photo has no preview`);
    const key = faceKey(familyId, `${faceId}-${face.pictureVersion}`);
    const preview = await buffer(await this.storage.read(face.preview));
    const picture = await facePicture(await pixelsOf(preview), face);
    await this.storage.put(key, picture, DERIVATIVE_MIME);
    await this.familyDb.run(ctx, async (trx) => {
      const now = new Date();
      // The photo first, the order everyone who changes faces locks in.
      await trx
        .updateTable('asset')
        .set({ updatedAt: now })
        .where('id', '=', (eb) =>
          eb.selectFrom('face').select('assetId').where('id', '=', faceId).$asScalar().$notNull(),
        )
        .execute();
      const current = await trx
        .selectFrom('face')
        .innerJoin('asset', 'asset.id', 'face.assetId')
        .select('asset.pictureVersion')
        .where('face.id', '=', faceId)
        .forUpdate('face')
        .executeTakeFirst();
      // Turned meanwhile, the photo has it elsewhere: another job makes its picture.
      if (current?.pictureVersion !== face.pictureVersion) {
        const why = current ? 'its photo was turned' : 'deleted';
        this.logger.log(`Face ${faceId}: ${why} while its picture was made`);
        await orphanKeys(trx, familyId, [key]);
        return;
      }
      await trx
        .updateTable('face')
        .set({ pictureKey: key, updatedAt: now })
        .where('id', '=', faceId)
        .execute();
    });
  }
}
