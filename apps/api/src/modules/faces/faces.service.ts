import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { isUuid, presignPicture, visibleAssets } from '../assets/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import type { FaceRef } from './groups.service.js';
import { faceRights, mayDeleteFace, mayName } from './rights.js';

export interface PhotoFace extends FaceRef {
  state: 'named' | 'suggested' | 'open';
  /** The named or the suggested one. */
  person: { id: string; name: string } | null;
  /** Whether the caller may name, confirm, refuse or correct it. */
  canName: boolean;
  /** Whether the caller may take it off the photo. */
  canDelete: boolean;
}

export interface PhotoFaces {
  /** Whether anybody looked for faces; ones drawn by hand may be there whatever it is. */
  status: 'waiting' | 'ready' | 'failed';
  /** Left to right. */
  faces: PhotoFace[];
}

const notFound = (code = 'NOT_FOUND') => new NotFoundException({ code, params: {} });

/** Faces of one photo, and the pictures of faces, on photos the caller sees. */
@Injectable()
export class FacesService {
  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  async ofPhoto(ctx: FamilyContext, assetId: string): Promise<PhotoFaces> {
    if (!isUuid(assetId)) throw notFound();
    return this.familyDb.run(ctx, async (trx) => {
      const photo = await visibleAssets(trx, ctx)
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select(['asset.ownerId', 'asset.visibility', 'asset.status', 'blob.facesStatus'])
        .select('asset.pictureVersion')
        .where('asset.id', '=', assetId)
        .where('asset.kind', '=', 'photo')
        .executeTakeFirst();
      if (!photo) throw notFound();
      const faces = await trx
        .selectFrom('face')
        // Somebody whose card was deleted names nobody.
        .leftJoin('person as named', (join) =>
          join.onRef('named.id', '=', 'face.personId').on('face.state', '=', 'named'),
        )
        .leftJoin('person as suggested', (join) =>
          join.onRef('suggested.id', '=', 'face.suggestedId').on('face.state', '=', 'open'),
        )
        .select(['face.id', 'face.assetId', 'face.x', 'face.y', 'face.w', 'face.h'])
        .select(['face.createdBy', 'named.id as namedId', 'named.name as namedName'])
        .select(['suggested.id as suggestedId', 'suggested.name as suggestedName'])
        .where('face.assetId', '=', assetId)
        .where('face.state', '!=', 'deleted')
        .orderBy('face.x')
        .orderBy('face.y')
        .orderBy('face.id')
        .execute();
      const rights = await faceRights(trx, ctx);
      const canName = mayName(rights, photo);
      return {
        status: status(photo),
        faces: faces.map(
          ({ createdBy, namedId, namedName, suggestedId, suggestedName, ...face }): PhotoFace => ({
            ...face,
            pictureVersion: photo.pictureVersion,
            ...(namedId !== null
              ? { state: 'named', person: { id: namedId, name: namedName! } }
              : suggestedId !== null
                ? { state: 'suggested', person: { id: suggestedId, name: suggestedName! } }
                : { state: 'open', person: null }),
            canName,
            canDelete: mayDeleteFace(rights, ctx, { ownerId: photo.ownerId, createdBy }),
          }),
        ),
      };
    });
  }

  /** Where the picture of a face lives, as a short-lived presigned URL. */
  async picture(ctx: FamilyContext, faceId: string): Promise<string> {
    if (!isUuid(faceId)) throw notFound();
    const face = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('face', 'face.assetId', 'asset.id')
        .leftJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
        .select((eb) => eb.fn.coalesce('blobFace.pictureKey', 'face.pictureKey').as('pictureKey'))
        .where('asset.kind', '=', 'photo')
        .where('face.id', '=', faceId)
        .where('face.state', '!=', 'deleted')
        .executeTakeFirst(),
    );
    if (!face) throw notFound();
    if (face.pictureKey === null) throw notFound('PREVIEW_NOT_READY');
    return presignPicture(this.storage, face.pictureKey);
  }
}

function status(photo: { status: string; facesStatus: string | null }): PhotoFaces['status'] {
  if (photo.facesStatus === 'ready' || photo.facesStatus === 'failed') return photo.facesStatus;
  // A photo without previews is never looked at.
  return photo.status === 'failed' ? 'failed' : 'waiting';
}
