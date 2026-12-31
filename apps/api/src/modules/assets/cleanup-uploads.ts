import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey } from '../storage/index.js';
import {
  BUILD_PDF,
  PROCESS_BLOB,
  PROCESS_RETRY,
  RENDER_EDITS,
  TRANSCODE_RETRY,
  TRANSCODE_VIDEO,
} from './jobs.js';
import { requestPdf } from './pdf-request.js';
import type { PictureEdits } from './picture-edits.js';
import { requestCopy } from './show-picture.js';

const HOUR = 60 * 60 * 1000;
/** A pending upload with no activity (init, new part URLs, complete) for this long is abandoned. */
export const IDLE_LIMIT = 24 * HOUR;
/** No upload stays pending longer than this, however active. */
export const AGE_LIMIT = 7 * 24 * HOUR;
/** Verification retries with backoff for hours; still verifying after this, it gave up. */
export const VERIFY_LIMIT = 24 * HOUR;
/** How far back settled uploads are checked for a reserved object left behind. */
const ORPHAN_WINDOW = 8 * 24 * HOUR;
/** A blob still unprocessed this long after it was stored lost its job (or predates A2). */
export const PROCESS_LIMIT = 24 * HOUR;
/** Unprocessed after this many days of attempts (a worker killed by the file, say): it fails. */
export const PROCESS_GIVE_UP = 3 * 24 * HOUR;

interface Leftover {
  key: string;
  multipartUploadId: string | null;
}

/**
 * The nightly cleanup: abandoned uploads expire and their bytes go; uploads whose verification
 * gave up fail; reserved objects that a
 * settled upload left without a blob (a delete that failed after verification) are swept; blobs
 * whose processing never finished are queued again; ready videos without a 720p rendition (those
 * from before A4, or whose job was lost) get one queued; so do corrected copies asked for whose job
 * was lost. Runs family by family, as no one in particular (SYSTEM_ACTOR).
 */
@Injectable()
export class CleanupUploads {
  private readonly logger = new Logger('CleanupUploads');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly jobs: JobsService,
  ) {}

  /** Returns the number of uploads expired. */
  async run(now: Date = new Date()): Promise<number> {
    const families = await this.db.selectFrom('organization').select('id').execute();
    let expired = 0;
    for (const { id: familyId } of families) {
      const leftovers = await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const gone = await trx
          .updateTable('upload')
          .set({ status: 'failed', errorCode: 'UPLOAD_EXPIRED', updatedAt: now })
          .where('status', '=', 'pending')
          .where((eb) =>
            eb.or([
              eb('lastActivityAt', '<', new Date(now.getTime() - IDLE_LIMIT)),
              eb('createdAt', '<', new Date(now.getTime() - AGE_LIMIT)),
            ]),
          )
          .returning(['blobId', 'multipartUploadId'])
          .execute();
        // Out of retries: fail it. Its object goes with the orphans below unless a blob owns it.
        await trx
          .updateTable('upload')
          .set({ status: 'failed', errorCode: 'VERIFY_FAILED', updatedAt: now })
          .where('status', '=', 'verifying')
          .where('lastActivityAt', '<', new Date(now.getTime() - VERIFY_LIMIT))
          .execute();
        const orphans = await trx
          .selectFrom('upload')
          .select(['blobId'])
          .where('status', 'in', ['done', 'failed'])
          .where('updatedAt', '>', new Date(now.getTime() - ORPHAN_WINDOW))
          .where((eb) =>
            eb.not(
              eb.exists(
                eb.selectFrom('blob').select('blob.id').whereRef('blob.id', '=', 'upload.blobId'),
              ),
            ),
          )
          .execute();
        const hopeless = await trx
          .updateTable('blob')
          .set({ processingStatus: 'failed', processingError: 'PROCESSING_FAILED' })
          .where('processingStatus', '=', 'pending')
          .where('createdAt', '<', new Date(now.getTime() - PROCESS_GIVE_UP))
          .returning('id')
          .execute();
        if (hopeless.length > 0) {
          await trx
            .updateTable('asset')
            .set({ status: 'failed', updatedAt: now })
            .where(
              'blobId',
              'in',
              hopeless.map((b) => b.id),
            )
            .where('status', '=', 'processing')
            .execute();
        }
        // Queued again unless a job for it still waits or runs: a long backlog stays one job each.
        const unprocessed = await trx
          .selectFrom('blob')
          .select('id')
          .where('processingStatus', '=', 'pending')
          .where('createdAt', '<', new Date(now.getTime() - PROCESS_LIMIT))
          .where(({ not, exists }) =>
            not(
              exists(
                sql`(select 1 from pgboss.job where name = ${PROCESS_BLOB}
                  and state in ('created', 'retry', 'active')
                  and data->>'blobId' = blob.id::text)`,
              ),
            ),
          )
          .execute();
        for (const { id: blobId } of unprocessed) {
          await this.jobs.send(trx, PROCESS_BLOB, { familyId, blobId }, PROCESS_RETRY);
        }
        // A recorded failure is final: the viewer offers the original instead.
        const unrendered = await trx
          .selectFrom('blob')
          .select('id')
          .where('processingStatus', '=', 'ready')
          .where('mime', 'like', 'video/%')
          .where('videoError', 'is', null)
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('blobDerivative')
                  .select('blobDerivative.id')
                  .whereRef('blobDerivative.blobId', '=', 'blob.id')
                  .where('blobDerivative.kind', '=', 'video_720'),
              ),
            ),
          )
          .where(({ not, exists }) =>
            not(
              exists(
                sql`(select 1 from pgboss.job where name = ${TRANSCODE_VIDEO}
                  and state in ('created', 'retry', 'active')
                  and data->>'blobId' = blob.id::text)`,
              ),
            ),
          )
          .execute();
        for (const { id: blobId } of unrendered) {
          await this.jobs.send(trx, TRANSCODE_VIDEO, { familyId, blobId }, TRANSCODE_RETRY);
        }
        const unmade = await trx
          .selectFrom('asset')
          .select(['id', 'editsWanted'])
          .where('editsWanted', 'is not', null)
          .where(({ not, exists }) =>
            not(
              exists(
                sql`(select 1 from pgboss.job where name = ${RENDER_EDITS}
                  and state in ('created', 'retry', 'active')
                  and data->>'assetId' = asset.id::text)`,
              ),
            ),
          )
          .orderBy('id')
          // One somebody is turning right now is no lost one.
          .forUpdate()
          .skipLocked()
          .execute();
        for (const { id, editsWanted } of unmade) {
          await requestCopy(trx, this.jobs, familyId, id, editsWanted as unknown as PictureEdits);
        }
        const unbuilt = await trx
          .selectFrom('asset')
          .select('id')
          .where('pagesVersion', 'is not', null)
          .where('pdfError', 'is', null)
          .where(sql<boolean>`pdf_version is distinct from pages_version`)
          .where(({ not, exists }) =>
            not(
              exists(
                sql`(select 1 from pgboss.job where name = ${BUILD_PDF}
                  and state in ('created', 'retry', 'active')
                  and data->>'assetId' = asset.id::text)`,
              ),
            ),
          )
          .orderBy('id')
          .forUpdate()
          .skipLocked()
          .execute();
        for (const { id } of unbuilt) await requestPdf(trx, this.jobs, familyId, id);
        expired += gone.length;
        return [
          ...gone.map((u) => ({
            key: blobKey(familyId, u.blobId),
            multipartUploadId: u.multipartUploadId,
          })),
          ...orphans.map((u) => ({ key: blobKey(familyId, u.blobId), multipartUploadId: null })),
        ];
      });
      await this.remove(leftovers);
    }
    if (expired > 0) {
      this.logger.log(`Expired ${expired} abandoned uploads`);
    }
    return expired;
  }

  private async remove(leftovers: Leftover[]): Promise<void> {
    for (const { key, multipartUploadId } of leftovers) {
      try {
        if (multipartUploadId) {
          await this.storage.abortMultipart(key, multipartUploadId).catch(() => undefined);
        }
        await this.storage.delete(key);
      } catch (error) {
        this.logger.warn(`Could not remove ${key}: ${(error as Error).message}`);
      }
    }
  }
}
