import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { purgeAssets } from './trash/purge.service.js';
import { memberCan } from '../identity/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey } from '../storage/index.js';
import { titleFromName } from './document-title.js';
import { requestFaces } from './face-request.js';
import { PROCESS_BLOB, PROCESS_RETRY, type VerifyUploadJob } from './jobs.js';
import { documentOrSelf, standsAlone } from './pages.js';
import { uploadedBlob } from './picture-edits.js';
import { requestText } from './text-request.js';

type Failure = 'HASH_MISMATCH' | 'FORBIDDEN' | 'UPLOAD_MISSING';

/**
 * Turns a completed upload into an asset, trusting only bytes the server hashed itself: the
 * claimed hash never links anyone to existing bytes. Same bytes in the family share one blob;
 * the uploader's answer is the same whether or not someone else (privately) had them.
 * Idempotent: anything but a `verifying` upload is left alone.
 */
@Injectable()
export class VerifyUpload {
  private readonly logger = new Logger('VerifyUpload');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly jobs: JobsService,
  ) {}

  async run(job: VerifyUploadJob): Promise<void> {
    const ctx = { familyId: job.familyId, userId: job.userId };
    const upload = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select(['blobId', 'status'])
        .where('id', '=', job.uploadId)
        .executeTakeFirst(),
    );
    if (upload?.status !== 'verifying') {
      return;
    }
    const key = blobKey(job.familyId, upload.blobId);
    // Hashing reads the whole object: no transaction stays open meanwhile.
    const actual = await this.hash(key);

    const keep = await this.familyDb.run(ctx, (trx) => this.settle(trx, job, key, actual));
    if (!keep) {
      try {
        await this.storage.delete(key);
      } catch (error) {
        // The cleanup job sweeps reserved objects left without a blob.
        this.logger.warn(`Could not delete ${key}: ${(error as Error).message}`);
      }
    }
  }

  /** Returns whether the reserved object is the blob's object and must be kept. */
  private async settle(
    trx: Transaction<DB>,
    job: VerifyUploadJob,
    key: string,
    actual: string | null,
  ): Promise<boolean> {
    const upload = await trx
      .selectFrom('upload')
      .selectAll()
      .where('id', '=', job.uploadId)
      .forUpdate()
      .executeTakeFirst();
    if (upload?.status !== 'verifying') {
      // Settled by a concurrent run; its outcome decides the object, so leave it alone.
      return true;
    }
    const fail = async (code: Failure) => {
      await trx
        .updateTable('upload')
        .set({ status: 'failed', errorCode: code, updatedAt: new Date() })
        .where('id', '=', upload.id)
        .execute();
      return false;
    };
    if (actual === null) {
      return fail('UPLOAD_MISSING');
    }
    // Locked: a removal running now either sees this asset or leaves no member row to find.
    if (!(await memberCan(trx, job.familyId, job.userId, 'asset', 'create', { lock: true }))) {
      return fail('FORBIDDEN');
    }
    if (actual !== upload.claimedSha256) {
      return fail('HASH_MISMATCH');
    }

    // A concurrent insert of the same bytes waits on the unique index, then finds the winner.
    const inserted = await trx
      .insertInto('blob')
      .values({
        id: upload.blobId,
        familyId: job.familyId,
        sha256: actual,
        size: upload.size,
        mime: upload.mime,
        storageKey: key,
      })
      .onConflict((oc) => oc.columns(['familyId', 'sha256']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (inserted) {
      await this.jobs.send(
        trx,
        PROCESS_BLOB,
        { familyId: job.familyId, blobId: inserted.id },
        PROCESS_RETRY,
      );
    }
    // Locked until commit: processing settles the blob under FOR UPDATE, so it either has settled
    // already (seen here as ready) or waits and then also settles this new asset. Not FOR SHARE:
    // asking for text or faces updates the row, and two uploads sharing it would deadlock.
    const blob = await trx
      .selectFrom('blob')
      .select(['id', 'processingStatus'])
      .where('sha256', '=', actual)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    const meta =
      blob.processingStatus === 'ready'
        ? await trx
            .selectFrom('photoMeta')
            .select(['takenAtLocal', 'takenAtOffset'])
            .where('blobId', '=', blob.id)
            .executeTakeFirst()
        : undefined;
    // A new asset on bytes already processed takes their state at once.
    const state =
      blob.processingStatus === 'ready'
        ? {
            status: 'ready',
            takenAtLocal: meta?.takenAtLocal ?? null,
            takenAtOffset: meta?.takenAtOffset ?? null,
          }
        : blob.processingStatus === 'failed'
          ? { status: 'failed' }
          : {};

    const ownAsset = () =>
      trx
        .selectFrom('asset')
        // A page's document stands for it.
        .select(documentOrSelf.as('id'))
        // As their upload, or as the corrected copy shown instead of it (A8c).
        .where((eb) => eb.or([eb('blobId', '=', blob.id), eb('originalBlobId', '=', blob.id)]))
        .where('ownerId', '=', job.userId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
    let assetId = (await ownAsset())?.id;
    if (!assetId) {
      const inserted = await trx
        .insertInto('asset')
        .values({
          familyId: job.familyId,
          ownerId: job.userId,
          blobId: blob.id,
          // Uploads from before documents have no kind: theirs follows the MIME type.
          kind: upload.kind ?? (upload.mime.startsWith('video/') ? 'video' : 'photo'),
          originalName: upload.originalName,
          fileModifiedAt: upload.fileModifiedAt,
          // A new upload is its owner's until they show it to the family.
          visibility: 'private',
          ...state,
        })
        .onConflict((oc) =>
          // The index's own expression: an owner holds an uploaded file once, whatever is shown of it.
          oc
            .expression(sql`family_id, owner_id, (coalesce(original_blob_id, blob_id))`)
            .where('deletedAt', 'is', null)
            .where('pageOf', 'is', null)
            .where('pagesVersion', 'is', null)
            .doNothing(),
        )
        .returning('id')
        .executeTakeFirst();
      if (inserted) {
        assetId = inserted.id;
        if (upload.kind === 'document') {
          await trx
            .insertInto('documentMeta')
            .values({
              assetId,
              familyId: job.familyId,
              title: titleFromName(upload.originalName),
            })
            .execute();
          // Bytes already processed are read for search now; processing asks for the rest.
          await requestText(trx, this.jobs, job.familyId, [blob.id]);
        } else {
          // Likewise faces: bytes looked at already give this photo its own at once.
          await requestFaces(trx, this.jobs, job.familyId, [blob.id]);
        }
        // The same file in the owner's trash goes for good: an owner never holds it twice.
        const trashed = await trx
          .selectFrom('asset')
          .select('id')
          .where(uploadedBlob, '=', blob.id)
          .where('ownerId', '=', job.userId)
          .where('deletedAt', 'is not', null)
          .where(standsAlone)
          .execute();
        await purgeAssets(
          trx,
          job.familyId,
          job.userId,
          trashed.map((a) => a.id),
          this.jobs,
        );
        await recordAuditEvent(trx, {
          familyId: job.familyId,
          actorId: job.userId,
          action: 'asset.upload',
          targetType: 'asset',
          targetId: assetId,
        });
      } else {
        assetId = (await ownAsset())?.id;
      }
    }
    await trx
      .updateTable('upload')
      .set({ status: 'done', assetId, updatedAt: new Date() })
      .where('id', '=', upload.id)
      .execute();
    return blob.id === upload.blobId;
  }

  /** SHA-256 of the stored object, or null when it is gone. */
  private async hash(key: string): Promise<string | null> {
    if (!(await this.storage.head(key))) {
      return null;
    }
    const digest = createHash('sha256');
    for await (const chunk of await this.storage.read(key)) {
      digest.update(chunk as Buffer);
    }
    return digest.digest('hex');
  }
}
