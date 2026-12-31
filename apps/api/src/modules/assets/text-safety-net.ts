import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { JobsService } from '../jobs/index.js';
import { EXTRACT_RETRY, EXTRACT_TEXT } from './jobs.js';
import { requestText } from './text-request.js';

/**
 * Text still pending this long after it was asked for, with no job left to read it (a worker
 * killed by the file, say), fails. Text whose job still waits behind others never does.
 */
export const TEXT_GIVE_UP = 3 * 24 * 60 * 60 * 1000;

/**
 * The text safety net, nightly and at worker start (A8b): ready blobs of live documents and pages whose
 * text nobody asked for (documents from before A8b, or a lost request) are asked for; pending
 * ones with no job waiting or running are queued again, or, when asked for over 3 days ago, fail
 * with `TEXT_FAILED` instead. Runs family by family, as no one in particular.
 */
@Injectable()
export class TextSafetyNet {
  private readonly logger = new Logger('TextSafetyNet');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async run(now: Date = new Date()): Promise<void> {
    const families = await this.db.selectFrom('organization').select('id').execute();
    for (const { id: familyId } of families) {
      await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const noJob = sql<boolean>`not exists (select 1 from pgboss.job
          where name = ${EXTRACT_TEXT} and state in ('created', 'retry', 'active')
            and data->>'blobId' = blob.id::text)`;
        await trx
          .updateTable('blob')
          .set({ textStatus: 'failed', textError: 'TEXT_FAILED' })
          .where('textStatus', '=', 'pending')
          .where('textRequestedAt', '<', new Date(now.getTime() - TEXT_GIVE_UP))
          .where(noJob)
          .execute();
        const lost = await trx
          .selectFrom('blob')
          .select('id')
          .where('textStatus', '=', 'pending')
          .where(noJob)
          .execute();
        for (const { id: blobId } of lost) {
          await this.jobs.send(trx, EXTRACT_TEXT, { familyId, blobId }, EXTRACT_RETRY);
        }
        const unasked = await trx
          .selectFrom('blob')
          .select('blob.id')
          .where('blob.textStatus', 'is', null)
          .where('blob.processingStatus', '=', 'ready')
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom('asset')
                .select('asset.id')
                .whereRef('asset.blobId', '=', 'blob.id')
                // Pages (A8d) are read, the PDF made of them is not.
                .where('asset.kind', 'in', ['document', 'page'])
                .where('asset.pagesVersion', 'is', null)
                .where('asset.deletedAt', 'is', null),
            ),
          )
          .execute();
        const asked = await requestText(
          trx,
          this.jobs,
          familyId,
          unasked.map((b) => b.id),
          now,
        );
        if (lost.length + asked.length > 0) {
          this.logger.log(
            `Family ${familyId}: text queued for ${lost.length + asked.length} blobs`,
          );
        }
      });
    }
  }
}
