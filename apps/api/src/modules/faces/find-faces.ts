import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import {
  DERIVATIVE_MIME,
  type FindFacesJob,
  GROUP_FACES,
  orphanKeys,
  spreadFaces,
} from '../assets/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, faceKey } from '../storage/index.js';
import { facePicture, previewKey, readPixels } from './crop-face.js';
import { FACE_ENGINE, type FaceEngine, type FoundFace } from './engine/face-engine.js';
import { vectorBytes } from './vectors.js';

type Found = FoundFace & { pictureKey: string };

/**
 * The faces of a photo's bytes (A15). Works a blob whose faces were asked for
 * (`faces_status = 'pending'`): looks at its stored preview, stores a picture of each face, and
 * settles in one transaction the blob, its `blob_face` rows and the `face` rows of every photo
 * on it (`spreadFaces`). Runs as the system actor. Idempotent: the pictures' keys belong to the
 * request, so a repeated attempt overwrites them, and only the first of two runs settles. A
 * failure throws, so pg-boss retries it, until the last attempt settles `failed` /
 * `FACES_FAILED`; the photo itself stays as it is.
 */
@Injectable()
export class FindFaces {
  private readonly logger = new Logger('FindFaces');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    @Inject(FACE_ENGINE) private readonly engine: FaceEngine,
    private readonly jobs: JobsService,
  ) {}

  async run({ familyId, blobId }: FindFacesJob, attempt?: JobAttempt): Promise<void> {
    const ctx = { familyId, userId: SYSTEM_ACTOR };
    const written: string[] = [];
    try {
      await this.look(ctx, blobId, written);
    } catch (error) {
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Blob ${blobId}: faces: giving up: ${(error as Error).message}`);
      await this.fail(ctx, blobId, written);
    }
  }

  /** `written` takes the keys of the pictures as they are stored. */
  private async look(ctx: FamilyContext, blobId: string, written: string[]): Promise<void> {
    const asked = await this.familyDb.run(ctx, async (trx) => {
      const blob = await trx
        .selectFrom('blob')
        .select('facesRequestedAt')
        .where('id', '=', blobId)
        .where('facesStatus', '=', 'pending')
        .executeTakeFirst();
      return blob && { at: blob.facesRequestedAt, preview: await previewKey(trx, blobId) };
    });
    if (!asked) return;
    const image = await readPixels(this.storage, asked.preview);
    const found: Found[] = [];
    for (const face of await this.engine.find(image)) {
      // Never the same for another request: a key parked for deletion is not used again.
      const pictureKey = faceKey(
        ctx.familyId,
        `${blobId}-${asked.at?.getTime() ?? 0}-${found.length}`,
      );
      written.push(pictureKey);
      await this.storage.put(pictureKey, await facePicture(image, face.box), DERIVATIVE_MIME);
      found.push({ ...face, pictureKey });
    }
    await this.settle(ctx, blobId, found);
  }

  private async settle(ctx: FamilyContext, blobId: string, found: Found[]): Promise<void> {
    const { familyId } = ctx;
    await this.familyDb.run(ctx, async (trx) => {
      if (!(await this.lock(trx, blobId))) {
        // Purged, or settled by another run, whose pictures these may be.
        return this.parkUnused(
          trx,
          familyId,
          blobId,
          found.map((f) => f.pictureKey),
        );
      }
      // Averages made of the former vectors are made again.
      await trx
        .updateTable('person')
        .set({ facesStale: true })
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('face')
            .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
            .select('face.personId')
            .where('blobFace.blobId', '=', blobId)
            .where('face.state', '=', 'named')
            .where('face.personId', 'is not', null)
            .$narrowType<{ personId: string }>(),
        )
        .execute();
      const former = await trx
        .deleteFrom('blobFace')
        .where('blobId', '=', blobId)
        .returning('pictureKey')
        .execute();
      if (found.length > 0) {
        await trx
          .insertInto('blobFace')
          .values(
            found.map(({ box: { x, y, w, h }, score, vector, pictureKey }) => ({
              ...{ familyId, blobId, x, y, w, h, score, pictureKey },
              vector: vectorBytes(vector),
              model: this.engine.model,
            })),
          )
          .execute();
      }
      await this.parkUnused(
        trx,
        familyId,
        blobId,
        former.map((f) => f.pictureKey),
      );
      await trx
        .updateTable('blob')
        .set({ facesStatus: 'ready', facesError: null, facesModel: this.engine.model })
        .where('id', '=', blobId)
        .execute();
      const changed = await spreadFaces(trx, familyId, blobId);
      if (changed.length + former.length > 0) {
        await this.jobs.send(trx, GROUP_FACES, { familyId });
      }
    });
  }

  private async fail(ctx: FamilyContext, blobId: string, written: string[]): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      if (await this.lock(trx, blobId)) {
        await trx
          .updateTable('blob')
          .set({
            facesStatus: 'failed',
            facesError: 'FACES_FAILED',
            facesModel: this.engine.model,
          })
          .where('id', '=', blobId)
          .execute();
      }
      await this.parkUnused(trx, ctx.familyId, blobId, written);
    });
  }

  /**
   * Locks the blob's photos, then the blob, the order purges and switches of kind lock in.
   * False when the blob is gone or no longer waits for its faces.
   */
  private async lock(trx: Transaction<DB>, blobId: string): Promise<boolean> {
    await trx
      .selectFrom('asset')
      .select('id')
      .where('blobId', '=', blobId)
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
    const blob = await trx
      .selectFrom('blob')
      .select('facesStatus')
      .where('id', '=', blobId)
      .forUpdate()
      .executeTakeFirst();
    return blob?.facesStatus === 'pending';
  }

  /** Parks for deletion those of `keys` that none of the blob's faces has for its picture. */
  private async parkUnused(
    trx: Transaction<DB>,
    familyId: string,
    blobId: string,
    keys: string[],
  ): Promise<void> {
    if (keys.length === 0) return;
    const used = await trx
      .selectFrom('blobFace')
      .select('pictureKey')
      .where('blobId', '=', blobId)
      .where('pictureKey', 'in', keys)
      .execute();
    const inUse = new Set(used.map((f) => f.pictureKey));
    await orphanKeys(
      trx,
      familyId,
      keys.filter((key) => !inUse.has(key)),
    );
  }
}
