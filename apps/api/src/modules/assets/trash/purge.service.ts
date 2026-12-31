import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../../database/index.js';
import { recordAuditEvent } from '../../audit/index.js';
import type { JobsService } from '../../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../../storage/index.js';
import { anyOf } from '../ids.js';
import { lockFaces, markStale, requestGrouping } from '../face-request.js';

/**
 * Deletes assets for good, inside the caller's transaction: their rows go, each leaves a
 * tombstone (for sync) and an `asset.purge` audit event, and a blob no asset uses any more
 * (live or in the trash, anyone's) goes with its metadata, derivatives and faces. The storage
 * keys it frees, and those of faces drawn on the assets, wait in `orphan_object`;
 * `PurgeService.sweep` deletes the objects after the commit. Averages made of the assets' faces
 * are made again without them.
 * Only assets still in the trash go: one restored or purged meanwhile is left alone. Pages go with
 * their document (A8d), never alone.
 */
export async function purgeAssets(
  trx: Transaction<DB>,
  familyId: string,
  actorId: string | null,
  assetIds: readonly string[],
  jobs: JobsService,
): Promise<void> {
  if (assetIds.length === 0) return;
  // Asset rows first, then blobs: the order delete and restore lock in, so they never deadlock.
  // A row restored or purged by a transaction that commits first is re-checked and skipped.
  const lock = trx
    .selectFrom('asset')
    .select(['id', 'blobId', 'originalBlobId'])
    .where('familyId', '=', familyId)
    .where('deletedAt', 'is not', null)
    .orderBy('id')
    .forUpdate();
  const asked = await lock.where('id', 'in', assetIds).where('pageOf', 'is', null).execute();
  if (asked.length === 0) return;
  const askedIds = asked.map((a) => a.id);
  const assets = [...asked, ...(await lock.where('pageOf', '=', anyOf(askedIds)).execute())];
  // A corrected picture has two files: the copy shown and the uploaded one.
  const blobIds = [
    ...new Set(assets.flatMap((a) => [a.blobId, ...(a.originalBlobId ? [a.originalBlobId] : [])])),
  ].sort();
  // The same lock processing and verification take, in a stable order, so a purge never
  // interleaves with them on the same bytes.
  await trx
    .selectFrom('blob')
    .select('id')
    .where('id', 'in', blobIds)
    .orderBy('id')
    .forUpdate()
    .execute();
  const told = (
    await lockFaces(
      trx,
      assets.map((a) => a.id),
    )
  ).filter((f) => f.groupId !== null || f.personId !== null);
  // Drawn faces go before their photos do, for the keys of their pictures: a picture being made
  // right now is waited for, or finds its face gone and parks itself.
  const drawn = await trx
    .deleteFrom('face')
    .where(
      'assetId',
      'in',
      assets.map((a) => a.id),
    )
    .where('source', '=', 'drawn')
    .returning('pictureKey')
    .execute();
  await orphanKeys(
    trx,
    familyId,
    drawn.flatMap((f) => f.pictureKey ?? []),
  );
  await trx
    .deleteFrom('asset')
    .where(
      'id',
      'in',
      assets.map((a) => a.id),
    )
    .execute();
  if (told.length > 0) {
    await markStale(trx, told);
    await requestGrouping(trx, jobs, familyId);
  }
  await trx
    .insertInto('tombstone')
    .values(assets.map((a) => ({ familyId, entityType: 'asset', entityId: a.id })))
    .execute();
  for (const a of asked) {
    await recordAuditEvent(trx, {
      familyId,
      actorId,
      action: 'asset.purge',
      targetType: 'asset',
      targetId: a.id,
    });
  }
  await dropUnusedBlobs(trx, familyId, blobIds);
}

/**
 * Deletes those of these blobs that no asset shows or keeps as its uploaded file, with everything
 * computed from them; their objects wait for the sweep. The caller holds the blobs' locks.
 */
export async function dropUnusedBlobs(
  trx: Transaction<DB>,
  familyId: string,
  blobIds: readonly string[],
): Promise<void> {
  if (blobIds.length === 0) return;
  const users = await trx
    .selectFrom('asset')
    .select(['blobId', 'originalBlobId'])
    .where((eb) => eb.or([eb('blobId', 'in', blobIds), eb('originalBlobId', 'in', blobIds)]))
    .execute();
  const used = new Set(users.flatMap((a) => [a.blobId, a.originalBlobId]));
  const unused = blobIds.filter((id) => !used.has(id));
  if (unused.length === 0) return;
  const keys = [
    ...(await trx.selectFrom('blob').select('storageKey').where('id', 'in', unused).execute()),
    ...(await trx
      .selectFrom('blobDerivative')
      .select('storageKey')
      .where('blobId', 'in', unused)
      .execute()),
    ...(await trx
      .deleteFrom('blobFace')
      .where('blobId', 'in', unused)
      .returning('pictureKey as storageKey')
      .execute()),
  ].map((r) => r.storageKey);
  await trx.deleteFrom('photoMeta').where('blobId', 'in', unused).execute();
  await trx.deleteFrom('blobDerivative').where('blobId', 'in', unused).execute();
  await trx.deleteFrom('blob').where('id', 'in', unused).execute();
  await orphanKeys(trx, familyId, keys);
}

/**
 * Parks storage keys for deletion by the next sweep: objects a job wrote for a blob that was
 * deleted for good while the job ran.
 */
export async function orphanKeys(
  trx: Transaction<DB>,
  familyId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  await trx
    .insertInto('orphanObject')
    .values(keys.map((storageKey) => ({ familyId, storageKey })))
    .execute();
}

/**
 * Locks the blob a job is about to record derivatives for. When it was deleted for good while
 * the job ran, the objects the job wrote are parked for deletion instead, and it returns false.
 */
export async function lockBlobOrOrphan(
  trx: Transaction<DB>,
  familyId: string,
  blobId: string,
  keys: readonly string[],
): Promise<boolean> {
  const blob = await trx
    .selectFrom('blob')
    .select('id')
    .where('id', '=', blobId)
    .forShare()
    .executeTakeFirst();
  if (!blob) await orphanKeys(trx, familyId, keys);
  return blob !== undefined;
}

/** Deletes the objects permanent deletes left behind; a failure waits for the next sweep. */
@Injectable()
export class PurgeService {
  private readonly logger = new Logger('PurgeService');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  /** Deletes the family's orphaned objects; returns how many were deleted. */
  async sweep(familyId: string): Promise<number> {
    const ctx = { familyId, userId: SYSTEM_ACTOR };
    const orphans = await this.familyDb.run(ctx, (trx) =>
      trx.selectFrom('orphanObject').select(['id', 'storageKey']).orderBy('id').execute(),
    );
    let deleted = 0;
    for (const orphan of orphans) {
      try {
        await this.storage.delete(orphan.storageKey);
      } catch (error) {
        this.logger.warn(`Object ${orphan.storageKey}: ${(error as Error).message}`);
        continue;
      }
      await this.familyDb.run(ctx, (trx) =>
        trx.deleteFrom('orphanObject').where('id', '=', orphan.id).execute(),
      );
      deleted++;
    }
    return deleted;
  }
}
