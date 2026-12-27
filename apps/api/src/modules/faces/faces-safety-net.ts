import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import {
  CROP_FACE,
  type CropFaceJob,
  FACES_RETRY,
  FACE_MODEL,
  FIND_FACES,
  blobsToLookAt,
  requestFaces,
  requestGrouping,
} from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { hasModels } from './engine/models.js';
import { needsGrouping } from './group-faces.js';

const DAY = 24 * 60 * 60 * 1000;
/**
 * Faces still pending this long after they were asked for fail when their job ended on every
 * attempt without a word: the photo kills the worker, say, or takes forever. An attempt that
 * failed with an error knew better: it fails the photo itself, or the photo is not at fault. Only
 * time in which somebody could have looked counts.
 */
const FACES_GIVE_UP = 3 * DAY;
/** What pg-boss writes for them: the worker is gone, or the attempt took too long. */
const WITHOUT_A_WORD = '^(job timed out|job heartbeat timeout|handler execution exceeded .*)$';
/** How long an answer can be undone, at most: its row in `face_action` goes after this. */
const ACTION_KEPT = DAY;
/** An archive from before A15 is asked for in transactions of this many photos. */
const BATCH = 500;

/**
 * The faces safety net, nightly and at worker start (A15): photos nobody asked about, and those
 * another model looked at or that failed 30 days ago, are asked for; pending ones with no job are
 * queued again, or, when asked for over 3 days ago and their job never came to an end, fail with
 * `FACES_FAILED` instead. While this worker has no models none fails, and those queued again count
 * as asked for now. Where drawn faces have no picture, faces wait for grouping, or averages for
 * being made again, it asks for that. Also forgets the answers nobody can undo any more. Runs
 * family by family, as no one in particular.
 */
@Injectable()
export class FacesSafetyNet {
  private readonly logger = new Logger('FacesSafetyNet');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async run(now: Date = new Date()): Promise<void> {
    const families = await this.db.selectFrom('organization').select('id').execute();
    for (const { id: familyId } of families) {
      const queued = (await this.queueLost(familyId, now)) + (await this.askForRest(familyId, now));
      if (queued > 0) {
        this.logger.log(`Family ${familyId}: faces queued for ${queued} photos`);
      }
      await this.askForPictures(familyId);
      await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        if (await needsGrouping(trx)) await requestGrouping(trx, this.jobs, familyId);
      });
    }
  }

  private queueLost(familyId: string, now: Date): Promise<number> {
    return this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
      await trx
        .deleteFrom('faceAction')
        .where('createdAt', '<', new Date(now.getTime() - ACTION_KEPT))
        .execute();
      const pending = await trx
        .selectFrom('blob')
        .select(['id', 'facesRequestedAt'])
        .where('facesStatus', '=', 'pending')
        .execute();
      if (pending.length === 0) return 0;
      // Compared here and not by `not exists`: a new archive has tens of thousands of both, and
      // before their statistics are gathered PostgreSQL would compare each with each.
      const { rows } = await sql<{ blobId: string; failed: boolean; silent: boolean }>`
        select data->>'blobId' as "blobId", state = 'failed' as failed,
          coalesce(output->>'message', output->'value'->>'message') ~ ${WITHOUT_A_WORD} as silent
        from pgboss.job where name = ${FIND_FACES}
          and state in ('created', 'retry', 'active', 'failed')
          and data->>'familyId' = ${familyId}
        order by created_on`.execute(trx);
      const waiting = new Set(rows.filter((r) => !r.failed).map((r) => r.blobId));
      // pg-boss keeps a failed job for a week, but drops without a trace one that nobody started
      // for two (no models, or no worker): that photo was never tried, however long ago it was
      // asked for.
      const tried = new Set<string>();
      // The latest job of a blob says how it is now.
      for (const { blobId, failed, silent } of rows) {
        if (failed && silent) tried.add(blobId);
        else tried.delete(blobId);
      }
      const canLook = hasModels();
      const giveUp = new Date(now.getTime() - FACES_GIVE_UP);
      const lost: string[] = [];
      const failed: string[] = [];
      for (const { id, facesRequestedAt } of pending) {
        if (waiting.has(id)) continue;
        const old = facesRequestedAt !== null && facesRequestedAt < giveUp;
        (old && canLook && tried.has(id) ? failed : lost).push(id);
      }
      await trx
        .updateTable('blob')
        .set({
          facesStatus: 'failed',
          facesError: 'FACES_FAILED',
          facesModel: FACE_MODEL,
          facesRequestedAt: now,
        })
        .where('id', '=', sql<string>`any(${failed}::uuid[])`)
        .where('facesStatus', '=', 'pending')
        .execute();
      if (!canLook) {
        await trx
          .updateTable('blob')
          .set({ facesRequestedAt: now })
          .where('id', '=', sql<string>`any(${lost}::uuid[])`)
          .where('facesStatus', '=', 'pending')
          .execute();
      }
      for (const blobId of lost) {
        await this.jobs.send(trx, FIND_FACES, { familyId, blobId }, FACES_RETRY);
      }
      return lost.length;
    });
  }

  /** Faces drawn by hand whose picture was never made: its job failed, or was dropped unstarted. */
  private askForPictures(familyId: string): Promise<void> {
    return this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
      const faces = await trx
        .selectFrom('face')
        .innerJoin('asset', 'asset.id', 'face.assetId')
        .innerJoin('blobDerivative as preview', (join) =>
          join.onRef('preview.blobId', '=', 'asset.blobId').on('preview.kind', '=', 'preview_1440'),
        )
        .select('face.id')
        .where('face.source', '=', 'drawn')
        .where('face.state', '!=', 'deleted')
        .where('face.pictureKey', 'is', null)
        .where('asset.deletedAt', 'is', null)
        .execute();
      if (faces.length === 0) return;
      const waiting = await this.jobs.waiting<CropFaceJob>(trx, CROP_FACE, { familyId });
      const asked = new Set(waiting.map((job) => job.data.faceId));
      for (const { id: faceId } of faces) {
        if (asked.has(faceId)) continue;
        await this.jobs.send(trx, CROP_FACE, { familyId, faceId }, FACES_RETRY);
      }
    });
  }

  private async askForRest(familyId: string, now: Date): Promise<number> {
    let asked = 0;
    let after: string | undefined;
    for (;;) {
      const batch = await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const ids = (
          await blobsToLookAt(trx, now)
            .$if(after !== undefined, (q) => q.where('blob.id', '>', after!))
            .orderBy('blob.id')
            .limit(BATCH)
            // Two runs at once (two workers starting, say) share the work instead of colliding.
            .forUpdate('blob')
            .skipLocked()
            .execute()
        ).map((b) => b.id);
        await requestFaces(trx, this.jobs, familyId, ids, { now, backlog: true });
        return ids;
      });
      asked += batch.length;
      if (batch.length < BATCH) return asked;
      after = batch.at(-1);
    }
  }
}
