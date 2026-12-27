import { buffer } from 'node:stream/consumers';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import {
  DERIVATIVE_MIME,
  type FindFacesJob,
  GATHER_FOR,
  markStale,
  orphanKeys,
  requestGrouping,
  spreadFaces,
} from '../assets/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, faceKey, isGone } from '../storage/index.js';
import { facePicture, pixelsOf, previewKey } from './crop-face.js';
import {
  FACE_ENGINE,
  type FaceEngine,
  FaceEngineUnavailable,
  type FoundFace,
} from './engine/face-engine.js';
import { vectorBytes } from './vectors.js';

type Found = FoundFace & { pictureKey: string };

/** The photo itself is at fault: another attempt would end the same. */
class CannotLook extends Error {}

/**
 * The storage has this long for each picture. An attempt it keeps waiting ends by itself: one
 * that expires, or takes the worker down, counts against the photo (see the safety net).
 */
const STORAGE_ANSWERS = 60_000;

/**
 * The faces of a photo's bytes (A15). Works a blob whose faces were asked for
 * (`faces_status = 'pending'`): looks at its stored preview, stores a picture of each face, and
 * settles in one transaction the blob, its `blob_face` rows and the `face` rows of every photo
 * on it (`spreadFaces`). Runs as the system actor. Idempotent: the pictures' keys belong to the
 * request, so a repeated attempt overwrites them, and only the first of two runs settles.
 *
 * A failure throws, so pg-boss retries it. The last attempt settles `failed` / `FACES_FAILED`
 * only when the photo is at fault: the engine is loaded, and the preview is not there or was read
 * and cannot be looked at. When the storage does not answer or the models do not load, the blob
 * stays `pending`, and the safety net asks again.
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
      const { message } = error as Error;
      if (error instanceof CannotLook) {
        this.logger.error(`Blob ${blobId}: faces: giving up: ${message}`);
        return this.fail(ctx, blobId);
      }
      // What does not load said so itself, once.
      if (!(error instanceof FaceEngineUnavailable)) {
        this.logger.warn(`Blob ${blobId}: faces: left waiting: ${message}`);
        await this.parkOfPurged(ctx, blobId, written);
      }
      throw error;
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
    await this.engine.load();
    const preview = await this.read(asked.preview);
    const found: { face: FoundFace; picture: Uint8Array }[] = [];
    try {
      const image = await pixelsOf(preview);
      for (const face of await this.engine.find(image)) {
        found.push({ face, picture: await facePicture(image, face.box) });
      }
    } catch (cause) {
      throw new CannotLook((cause as Error).message, { cause });
    }
    const stored: Found[] = [];
    for (const { face, picture } of found) {
      // Never the same for another request: a key parked for deletion is not used again.
      const pictureKey = faceKey(
        ctx.familyId,
        `${blobId}-${asked.at?.getTime() ?? 0}-${stored.length}`,
      );
      written.push(pictureKey);
      await answered(this.storage.put(pictureKey, picture, DERIVATIVE_MIME));
      stored.push({ ...face, pictureKey });
    }
    await this.settle(ctx, blobId, stored);
  }

  private async read(key: string | undefined): Promise<Uint8Array> {
    if (key === undefined) throw new CannotLook('it has no preview');
    try {
      return await answered(this.storage.read(key).then((stream) => buffer(stream)));
    } catch (cause) {
      if (isGone(cause)) throw new CannotLook('its preview is not in the storage', { cause });
      throw cause;
    }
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
      // They lose their vectors below. Locked first, as everyone who changes faces does.
      const told = await trx
        .selectFrom('face')
        .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
        .select(['face.groupId', 'face.personId'])
        .where('blobFace.blobId', '=', blobId)
        .orderBy('face.id')
        .forUpdate('face')
        .execute();
      const former = await trx
        .deleteFrom('blobFace')
        .where('blobId', '=', blobId)
        .returning('pictureKey')
        .execute();
      // Averages made of the former vectors are made again.
      await markStale(trx, told);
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
        await requestGrouping(trx, this.jobs, familyId, GATHER_FOR);
      }
    });
  }

  private async fail(ctx: FamilyContext, blobId: string): Promise<void> {
    await this.familyDb.run(ctx, async (trx) => {
      if (!(await this.lock(trx, blobId))) return;
      await trx
        .updateTable('blob')
        .set({
          facesStatus: 'failed',
          facesError: 'FACES_FAILED',
          facesModel: this.engine.model,
          // The last try, from which the safety net counts.
          facesRequestedAt: new Date(),
        })
        .where('id', '=', blobId)
        .execute();
    });
  }

  /**
   * Pictures of an attempt that broke off are written over by the next one under the same keys,
   * and parked only when none will come: the blob was purged, or settled by another run.
   */
  private async parkOfPurged(ctx: FamilyContext, blobId: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.familyDb.run(ctx, async (trx) => {
      if (!(await this.lock(trx, blobId))) await this.parkUnused(trx, ctx.familyId, blobId, keys);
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

/** Fails when the storage keeps us waiting. */
async function answered<T>(asked: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      asked,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`the storage did not answer in ${STORAGE_ANSWERS / 1000} s`)),
          STORAGE_ANSWERS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
