import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type FamilyContext, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { type ExtractTextJob, TEXT_PAGE_LIMIT } from './jobs.js';
import { MediaError } from './media/derivatives.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, type HeifDecoder } from './media/heif-decoder.js';
import { readMetadata } from './media/metadata.js';
import { OCR_ENGINE, type OcrEngine } from './media/ocr.js';
import { PDF_RENDERER, PdfPageError, type PdfRenderer } from './media/pdf-renderer.js';
import { uprightSource } from './media/upright-source.js';

type Source = 'layer' | 'ocr';

/**
 * A document's text, per page, for search (A8b). Works a blob whose text was asked for
 * (`text_status = 'pending'`) and that processing settled as ready: a PDF's pages 1 to 100 from
 * their text layer, or by OCR when a page's layer is (nearly) empty; an image as page 1, by OCR.
 * Each page is written as soon as it is read, so a retry goes on from the next one; a blob purged
 * or settled meanwhile takes no more pages and ends the job. Runs as the system actor. A page
 * that cannot be rendered in time or in memory is left blank and the next one is read; any other
 * failure fails the attempt, and the last attempt settles `failed` / `TEXT_FAILED`, as does at
 * once a PDF that pdf.js can no longer open.
 */
@Injectable()
export class ExtractText {
  private readonly logger = new Logger('ExtractText');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly exif: ExifToolHost,
    @Inject(HEIF_DECODER) private readonly heif: HeifDecoder,
    @Inject(PDF_RENDERER) private readonly pdf: PdfRenderer,
    @Inject(OCR_ENGINE) private readonly ocr: OcrEngine,
  ) {}

  async run(job: ExtractTextJob, attempt?: JobAttempt): Promise<void> {
    const ctx = { familyId: job.familyId, userId: SYSTEM_ACTOR };
    try {
      await this.extract(ctx, job.blobId);
    } catch (error) {
      if (error instanceof MediaError) {
        this.logger.warn(`Blob ${job.blobId}: text: ${error.code}`);
        return this.fail(ctx, job.blobId);
      }
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Blob ${job.blobId}: text: giving up: ${(error as Error).message}`);
      await this.fail(ctx, job.blobId);
    }
  }

  private async extract(ctx: FamilyContext, blobId: string): Promise<void> {
    const blob = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select(['id', 'mime', 'storageKey', 'pageCount', 'processingStatus', 'textStatus'])
        .select((eb) =>
          eb
            .selectFrom('blobPageText')
            .select((s) => s.fn.max('blobPageText.page').as('page'))
            .whereRef('blobPageText.blobId', '=', 'blob.id')
            .as('lastPage'),
        )
        .where('id', '=', blobId)
        .executeTakeFirst(),
    );
    if (blob?.processingStatus !== 'ready' || blob.textStatus !== 'pending') {
      return;
    }
    const pdf = blob.mime === 'application/pdf';
    const last = pdf ? Math.min(blob.pageCount ?? TEXT_PAGE_LIMIT, TEXT_PAGE_LIMIT) : 1;
    const start = (blob.lastPage ?? 0) + 1;
    if (start <= last) {
      const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-text-'));
      try {
        const original = join(dir, 'original');
        await pipeline(await this.storage.read(blob.storageKey), createWriteStream(original));
        const going = pdf
          ? await this.readPdf(ctx, blobId, original, start, last)
          : await this.readImage(ctx, blobId, original, blob.mime, dir);
        if (!going) return;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    await this.familyDb.run(ctx, async (trx) => {
      const read = await trx
        .selectFrom('blobPageText')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('blobId', '=', blobId)
        .executeTakeFirstOrThrow();
      await trx
        .updateTable('blob')
        .set({ textStatus: 'ready', textError: null, textPages: Number(read.n) })
        .where('id', '=', blobId)
        .where('textStatus', '=', 'pending')
        .execute();
    });
  }

  /** False when the blob stopped taking pages (purged or settled meanwhile). */
  private async readPdf(
    ctx: FamilyContext,
    blobId: string,
    path: string,
    start: number,
    last: number,
  ): Promise<boolean> {
    let next = start;
    while (next <= last) {
      try {
        for await (const page of this.pdf.pages(path, next, last)) {
          const text = page.image ? await this.ocr.recognize(page.image) : page.text;
          if (!(await this.write(ctx, blobId, page.page, text, page.image ? 'ocr' : 'layer'))) {
            return false;
          }
          next = page.page + 1;
        }
        return true;
      } catch (error) {
        if (!(error instanceof PdfPageError)) throw error;
        // One heavy page never loses the others: it stays blank, and a new thread reads on.
        this.logger.warn(`Blob ${blobId}: page ${error.page}: ${error.code}: left blank`);
        if (!(await this.write(ctx, blobId, error.page, '', 'layer'))) return false;
        next = error.page + 1;
      }
    }
    return true;
  }

  private async readImage(
    ctx: FamilyContext,
    blobId: string,
    path: string,
    mime: string,
    dir: string,
  ): Promise<boolean> {
    const meta = await readMetadata(this.exif.exiftool, path, 'photo');
    const source = await uprightSource(this.exif.exiftool, this.heif, path, mime, meta, dir);
    const text = await this.ocr.recognize('raw' in source ? source.raw : source);
    return this.write(ctx, blobId, 1, text, 'ocr');
  }

  /** Writes one page while the blob still waits for its text; false when it no longer does. */
  private async write(
    ctx: FamilyContext,
    blobId: string,
    page: number,
    text: string,
    source: Source,
  ): Promise<boolean> {
    // Postgres text cannot hold NUL, which some PDFs put in their text layer.
    const clean = text.replaceAll('\u0000', '');
    const written = await this.familyDb.run(ctx, (trx) =>
      trx
        .insertInto('blobPageText')
        .columns(['blobId', 'familyId', 'page', 'text', 'source'])
        .expression((eb) =>
          eb
            .selectFrom('blob')
            .select((s) => [
              'blob.id',
              'blob.familyId',
              s.val(page).as('page'),
              s.val(clean).as('text'),
              s.val(source).as('source'),
            ])
            .where('blob.id', '=', blobId)
            .where('blob.textStatus', '=', 'pending'),
        )
        .onConflict((oc) => oc.doNothing())
        .returning('page')
        .executeTakeFirst(),
    );
    return written !== undefined;
  }

  private async fail(ctx: FamilyContext, blobId: string): Promise<void> {
    await this.familyDb.run(ctx, (trx) =>
      trx
        .updateTable('blob')
        .set({ textStatus: 'failed', textError: 'TEXT_FAILED' })
        .where('id', '=', blobId)
        .where('textStatus', '=', 'pending')
        .execute(),
    );
  }
}
