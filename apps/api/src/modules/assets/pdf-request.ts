import { type RawBuilder, type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import type { JobsService } from '../jobs/index.js';
import { BUILD_PDF, type BuildPdfJob, RENDER_RETRY } from './jobs.js';
import { dropUnusedBlobs } from './trash/purge.service.js';

/** Of a document made of pages (A8d): whether its PDF is what its pages are now. */
export type PdfState = 'making' | 'ready' | 'failed';

/**
 * The state of the row's `asset`; null when it is not made of pages. A page that waits for its
 * turned copy counts at once: whoever asked for the turn must not be given the PDF without it.
 */
export const pdfState: RawBuilder<PdfState | null> = sql`case
  when asset.pages_version is null then null
  when exists (select from asset page
    where page.page_of = asset.id and page.edits_wanted is not null) then 'making'
  when asset.pdf_error is not null then 'failed'
  when asset.pdf_version is distinct from asset.pages_version then 'making'
  else 'ready' end`;

/** Changes made one after another within this many seconds are one PDF. */
const GATHER_SECONDS = 2;

/**
 * After any change of a document's pages or their pictures, in `trx`: a new version of it, and a
 * job to make its PDF. Until there is a first one, the document shows its first page's file. The
 * caller holds the document's lock.
 */
export async function pagesChanged(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  documentId: string,
): Promise<void> {
  const { pdfVersion, blobId } = await trx
    .updateTable('asset')
    .set({ pagesVersion: sql`pages_version + 1`, pdfError: null, updatedAt: new Date() })
    .where('id', '=', documentId)
    .returning(['pdfVersion', 'blobId'])
    .executeTakeFirstOrThrow();
  if (pdfVersion === null) {
    const first = await trx
      .selectFrom('asset')
      .select('blobId')
      .where('pageOf', '=', documentId)
      .orderBy('pageNumber')
      .limit(1)
      .executeTakeFirstOrThrow();
    if (first.blobId !== blobId) await showFile(trx, familyId, documentId, blobId, first.blobId);
  }
  await requestPdf(trx, jobs, familyId, documentId);
}

/** The PDF of the pages as they are, made (again) by the worker. */
export async function requestPdf(
  trx: Transaction<DB>,
  jobs: JobsService,
  familyId: string,
  documentId: string,
): Promise<void> {
  // Chosen here, not by the job: its retries write over the same objects.
  const { version, blobId } = await trx
    .selectFrom('asset')
    .select(['pagesVersion as version', sql<string>`uuidv7()`.as('blobId')])
    .where('id', '=', documentId)
    .executeTakeFirstOrThrow();
  const job: BuildPdfJob = { familyId, assetId: documentId, version: version!, blobId };
  await jobs.send(trx, BUILD_PDF, job, { ...RENDER_RETRY, startAfter: GATHER_SECONDS });
}

/** The document shows another file; the one before goes, unless something else uses it. */
export async function showFile(
  trx: Transaction<DB>,
  familyId: string,
  documentId: string,
  before: string,
  blobId: string,
): Promise<void> {
  await trx
    .selectFrom('blob')
    .select('id')
    .where('id', 'in', [before, blobId])
    .orderBy('id')
    .forUpdate()
    .execute();
  await trx
    .updateTable('asset')
    .set({ blobId, pictureVersion: sql`picture_version + 1`, updatedAt: new Date() })
    .where('id', '=', documentId)
    .execute();
  await dropUnusedBlobs(trx, familyId, [before]);
}
