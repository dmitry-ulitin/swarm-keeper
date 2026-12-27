import type { Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { memberCan } from '../identity/index.js';

/** What the caller's role allows with faces on the family's photos. */
export interface FaceRights {
  name: boolean;
  delete: boolean;
}

export async function faceRights(trx: Transaction<DB>, ctx: FamilyContext): Promise<FaceRights> {
  return {
    name: await memberCan(trx, ctx.familyId, ctx.userId, 'face', 'name'),
    delete: await memberCan(trx, ctx.familyId, ctx.userId, 'face', 'delete'),
  };
}

/**
 * Whether the caller may say who a face on a photo they see is, or that it is not somebody. A
 * private photo they see is their own.
 */
export const mayName = (rights: FaceRights, photo: { visibility: string }): boolean =>
  photo.visibility === 'private' || rights.name;

/** Whether they may take it off the photo: also a frame they drew, and any on a photo of theirs. */
export const mayDeleteFace = (
  rights: FaceRights,
  ctx: FamilyContext,
  face: { ownerId: string | null; createdBy: string | null },
): boolean => face.ownerId === ctx.userId || face.createdBy === ctx.userId || rights.delete;
