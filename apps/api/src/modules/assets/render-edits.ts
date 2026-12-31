import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { type JobAttempt, JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey, derivativeKey } from '../storage/index.js';
import { DERIVATIVE_MIME, upsertDerivative } from './derivative-rows.js';
import type { RenderEditsJob } from './jobs.js';
import { type Rendered, renderDerivatives } from './media/derivatives.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, type HeifDecoder } from './media/heif-decoder.js';
import { turnedPicture } from './media/turned-picture.js';
import { lockWithDocument } from './pages.js';
import { sameEdits, uploadedBlob } from './picture-edits.js';
import { showPicture } from './show-picture.js';
import { orphanKeys } from './trash/purge.service.js';

interface Made {
  sha256: string;
  size: number;
  mime: string;
  rendered: Rendered;
}

/**
 * Makes the corrected copy of a picture (A8c) and shows it: the uploaded file turned at full size,
 * its previews, and in one transaction their rows and the asset. Runs as the system actor.
 * Another correction asked for meanwhile wins: this one throws away what it stored. A retry writes
 * over the same objects; after the last attempt the asset shows what it did, with an error.
 */
@Injectable()
export class RenderEdits {
  private readonly logger = new Logger('RenderEdits');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly exif: ExifToolHost,
    @Inject(HEIF_DECODER) private readonly heif: HeifDecoder,
    private readonly jobs: JobsService,
  ) {}

  async run(job: RenderEditsJob, attempt?: JobAttempt): Promise<void> {
    try {
      await this.make(job);
    } catch (error) {
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Asset ${job.assetId}: giving up: ${(error as Error).message}`);
      await this.inFamily(job, async (trx) => {
        if (await wanted(trx, job)) {
          await trx
            .updateTable('asset')
            .set({ editsWanted: null, editsError: 'EDIT_FAILED', updatedAt: new Date() })
            .where('id', '=', job.assetId)
            .execute();
        }
        await forget(trx, job);
      });
    }
  }

  private async make(job: RenderEditsJob): Promise<void> {
    const source = await this.inFamily(job, async (trx) => {
      if (!(await wanted(trx, job))) {
        // An attempt before this one may have stored something.
        await forget(trx, job);
        return undefined;
      }
      return trx
        .selectFrom('asset')
        .innerJoin('blob', (join) => join.on('blob.id', '=', uploadedBlob))
        .select(['blob.storageKey', 'blob.mime'])
        .where('asset.id', '=', job.assetId)
        .executeTakeFirstOrThrow();
    });
    if (!source) return;
    const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-edits-'));
    try {
      const path = join(dir, 'original');
      await pipeline(await this.storage.read(source.storageKey), createWriteStream(path));
      const copy = await turnedPicture(
        this.exif.exiftool,
        this.heif,
        { path, mime: source.mime },
        job.edits.turn,
        job.blobId,
        dir,
      );
      const rendered = await renderDerivatives({ path: copy.path });
      const bytes = await readFile(copy.path);
      await this.storage.put(blobKey(job.familyId, job.blobId), bytes, copy.mime);
      for (const d of rendered.derivatives) {
        await this.storage.put(
          derivativeKey(job.familyId, job.blobId, d.kind),
          d.bytes,
          DERIVATIVE_MIME,
        );
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await this.settle(job, { sha256, size: bytes.length, mime: copy.mime, rendered });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async settle(job: RenderEditsJob, made: Made): Promise<void> {
    const { familyId, assetId, blobId } = job;
    await this.inFamily(job, async (trx) => {
      if (!(await wanted(trx, job))) return forget(trx, job);
      const { uploaded } = await trx
        .selectFrom('asset')
        .select(uploadedBlob.as('uploaded'))
        .where('id', '=', assetId)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('blob')
        .values({
          id: blobId,
          familyId,
          sha256: made.sha256,
          size: made.size,
          mime: made.mime,
          storageKey: blobKey(familyId, blobId),
          width: made.rendered.width,
          height: made.rendered.height,
          processingStatus: 'ready',
        })
        .execute();
      // The same camera, time and place, the names of the place included.
      const same = sql.raw(
        `family_id, taken_at_local, taken_at_offset, camera_make, camera_model, lens, latitude,
         longitude, altitude, raw, town_id, region_id, country_id, places_version`,
      );
      await sql`insert into photo_meta (blob_id, orientation, ${same})
        select ${blobId}, 1, ${same} from photo_meta where blob_id = ${uploaded}`.execute(trx);
      for (const d of made.rendered.derivatives) {
        await upsertDerivative(trx, familyId, blobId, {
          kind: d.kind,
          storageKey: derivativeKey(familyId, blobId, d.kind),
          mime: DERIVATIVE_MIME,
          size: d.bytes.length,
          width: d.width,
          height: d.height,
        });
      }
      await showPicture(trx, this.jobs, familyId, assetId, { blobId, edits: job.edits });
    });
  }

  private inFamily<T>(job: RenderEditsJob, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
    return this.familyDb.run({ familyId: job.familyId, userId: SYSTEM_ACTOR }, fn);
  }
}

/** Locks the asset (a page after its document); whether it still waits for what this job makes. */
async function wanted(trx: Transaction<DB>, job: RenderEditsJob): Promise<boolean> {
  if (!(await lockWithDocument(trx, job.assetId))) return false;
  const asset = await trx
    .selectFrom('asset')
    .select('editsWanted')
    .where('id', '=', job.assetId)
    .executeTakeFirst();
  return asset !== undefined && sameEdits(asset.editsWanted, job.edits);
}

/** Parks the objects of a copy that is not shown; one that is has its blob, and stays. */
async function forget(trx: Transaction<DB>, { familyId, blobId }: RenderEditsJob): Promise<void> {
  const shown = await trx
    .selectFrom('blob')
    .select('id')
    .where('id', '=', blobId)
    .executeTakeFirst();
  if (shown) return;
  await orphanKeys(trx, familyId, [
    blobKey(familyId, blobId),
    ...(['thumb_256', 'thumb_512', 'preview_1440'] as const).map((kind) =>
      derivativeKey(familyId, blobId, kind),
    ),
  ]);
}
