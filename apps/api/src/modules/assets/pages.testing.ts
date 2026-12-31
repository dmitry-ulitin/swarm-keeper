// Test helpers for documents made of pages (A8d): the jobs they ask for, run or looked at.
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import type { Database, FamilyContext } from '../../database/index.js';
import { FamilyDb } from '../../database/index.js';
import { JobsService } from '../jobs/index.js';
import { BUILD_PDF, type BuildPdfJob, RENDER_EDITS, type RenderEditsJob } from './jobs.js';
import { showPicture } from './show-picture.js';

export type EditsJob = RenderEditsJob;

/** The jobs to make a document's PDF, oldest first, done or not. */
export async function jobsOf(db: Database, documentId: string): Promise<BuildPdfJob[]> {
  const { rows } = await sql<{ data: BuildPdfJob }>`select data from pgboss.job
    where name = ${BUILD_PDF} and data->>'assetId' = ${documentId}
    order by created_on, id`.execute(db);
  return rows.map((r) => r.data);
}

/** What the job does for the turned copy an asset waits for, but for the picture itself. */
export async function copyMade(
  app: INestApplication,
  db: Database,
  ctx: FamilyContext,
  assetId: string,
): Promise<RenderEditsJob> {
  const { rows } = await sql<{ data: RenderEditsJob }>`select data from pgboss.job
    where name = ${RENDER_EDITS} and data->>'assetId' = ${assetId}
    order by created_on desc limit 1`.execute(db);
  const job = rows[0]!.data;
  await app.get(FamilyDb).run(ctx, async (trx) => {
    await trx
      .insertInto('blob')
      .values({
        ...{ id: job.blobId, familyId: ctx.familyId, size: 12, mime: 'image/jpeg' },
        ...{ sha256: job.blobId.replaceAll('-', '').repeat(2), storageKey: `test/${job.blobId}` },
        processingStatus: 'ready',
      })
      .execute();
    await showPicture(trx, app.get(JobsService), ctx.familyId, assetId, job);
  });
  return job;
}
