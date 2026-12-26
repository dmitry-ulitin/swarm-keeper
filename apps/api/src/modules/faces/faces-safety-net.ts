import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import {
  FACES_RETRY,
  FACE_MODEL,
  FIND_FACES,
  blobsToLookAt,
  requestFaces,
} from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { hasModels } from './engine/models.js';

const DAY = 24 * 60 * 60 * 1000;
/**
 * Faces still pending this long after they were asked for, with no job left to look for them (a
 * worker killed by the photo, say), fail. Those whose job still waits behind others never do.
 */
const FACES_GIVE_UP = 3 * DAY;
/** How long an answer can be undone, at most: its row in `face_action` goes after this. */
const ACTION_KEPT = DAY;
/** An archive from before A15 is asked for in transactions of this many photos. */
const BATCH = 500;

/**
 * The faces safety net, nightly and at worker start (A15): photos nobody asked about, and those
 * another model looked at, are asked for; pending ones with no job are queued again, or, when
 * asked for over 3 days ago, fail with `FACES_FAILED` instead, unless this worker has no models
 * to look with. Also forgets the answers nobody can undo any more. Runs family by family, as no
 * one in particular.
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
      const { rows } = await sql<{ blobId: string }>`select data->>'blobId' as "blobId"
        from pgboss.job where name = ${FIND_FACES} and state in ('created', 'retry', 'active')
          and data->>'familyId' = ${familyId}`.execute(trx);
      const waiting = new Set(rows.map((r) => r.blobId));
      const canLook = hasModels();
      const giveUp = new Date(now.getTime() - FACES_GIVE_UP);
      const lost: string[] = [];
      const failed: string[] = [];
      for (const { id, facesRequestedAt } of pending) {
        if (waiting.has(id)) continue;
        const old = facesRequestedAt !== null && facesRequestedAt < giveUp;
        (old && canLook ? failed : lost).push(id);
      }
      await trx
        .updateTable('blob')
        .set({ facesStatus: 'failed', facesError: 'FACES_FAILED', facesModel: FACE_MODEL })
        .where('id', '=', sql<string>`any(${failed}::uuid[])`)
        .where('facesStatus', '=', 'pending')
        .execute();
      for (const blobId of lost) {
        await this.jobs.send(trx, FIND_FACES, { familyId, blobId }, FACES_RETRY);
      }
      return lost.length;
    });
  }

  private async askForRest(familyId: string, now: Date): Promise<number> {
    let asked = 0;
    let after: string | undefined;
    for (;;) {
      const batch = await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const ids = (
          await blobsToLookAt(trx)
            .$if(after !== undefined, (q) => q.where('blob.id', '>', after!))
            .orderBy('blob.id')
            .limit(BATCH)
            // Two runs at once (two workers starting, say) share the work instead of colliding.
            .forUpdate('blob')
            .skipLocked()
            .execute()
        ).map((b) => b.id);
        await requestFaces(trx, this.jobs, familyId, ids, now);
        return ids;
      });
      asked += batch.length;
      if (batch.length < BATCH) return asked;
      after = batch.at(-1);
    }
  }
}
