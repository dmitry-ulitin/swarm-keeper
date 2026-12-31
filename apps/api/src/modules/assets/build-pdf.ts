import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import type { JobAttempt } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey, derivativeKey } from '../storage/index.js';
import { type DerivativeRow, upsertDerivative } from './derivative-rows.js';
import type { BuildPdfJob } from './jobs.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, type HeifDecoder } from './media/heif-decoder.js';
import { type PdfPicture, pdfPicture, writePdf } from './media/picture-pdf.js';
import { showFile } from './pdf-request.js';
import { orphanKeys } from './trash/purge.service.js';

const PDF = 'application/pdf';
const PREVIEWS = ['thumb_256', 'thumb_512', 'preview_1440'] as const;

interface Page {
  storageKey: string;
  mime: string;
}

interface Source {
  pages: Page[];
  /** The first page's previews: the document's own are the same pictures. */
  previews: DerivativeRow[];
}

/**
 * Makes the PDF of a document made of pages (A8d) and shows it. Runs as the system actor. The
 * pages are read, prepared and written one at a time. A change of them meanwhile wins: this PDF is
 * thrown away, the change has asked for its own. A retry writes over the same objects; after the
 * last attempt the document says that it could not be made.
 */
@Injectable()
export class BuildPdf {
  private readonly logger = new Logger('BuildPdf');

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    private readonly exif: ExifToolHost,
    @Inject(HEIF_DECODER) private readonly heif: HeifDecoder,
  ) {}

  async run(job: BuildPdfJob, attempt?: JobAttempt): Promise<void> {
    try {
      await this.make(job);
    } catch (error) {
      if (!attempt || attempt.retryCount < attempt.retryLimit) {
        throw error;
      }
      this.logger.error(`Asset ${job.assetId}: no PDF, giving up: ${(error as Error).message}`);
      await this.inFamily(job, async (trx) => {
        if (await wanted(trx, job)) {
          await trx
            .updateTable('asset')
            .set({ pdfError: 'PDF_FAILED', updatedAt: new Date() })
            .where('id', '=', job.assetId)
            .execute();
        }
        await forget(trx, job);
      });
    }
  }

  private async make(job: BuildPdfJob): Promise<void> {
    const source = await this.inFamily(job, async (trx) => {
      if (await wanted(trx, job)) return sourceOf(trx, job.assetId);
      // An attempt before this one may have stored something.
      await forget(trx, job);
      return undefined;
    });
    if (!source) return;
    const { familyId, blobId } = job;
    const hash = createHash('sha256');
    const hashed = async function* (parts: AsyncIterable<Buffer>) {
      for await (const part of parts) {
        hash.update(part);
        yield part;
      }
    };
    const body = Readable.from(hashed(writePdf(blobId, this.pictures(source.pages))), {
      objectMode: false,
    });
    // Whoever reads it hears of its error; storage that failed before has stopped listening.
    body.on('error', () => undefined);
    const { size } = await this.storage.putStream(blobKey(familyId, blobId), body, PDF);
    const previews: DerivativeRow[] = [];
    for (const preview of source.previews) {
      const storageKey = derivativeKey(familyId, blobId, preview.kind);
      const bytes = await buffer(await this.storage.read(preview.storageKey));
      await this.storage.put(storageKey, bytes, preview.mime);
      previews.push({ ...preview, storageKey });
    }
    await this.settle(job, {
      ...{ sha256: hash.digest('hex'), size, previews, pageCount: source.pages.length },
    });
  }

  private async *pictures(pages: Page[]): AsyncGenerator<PdfPicture> {
    for (const { storageKey, mime } of pages) {
      const dir = await mkdtemp(join(tmpdir(), 'swarm-keeper-pdf-'));
      try {
        const path = join(dir, 'original');
        await pipeline(await this.storage.read(storageKey), createWriteStream(path));
        yield await pdfPicture(this.exif.exiftool, this.heif, { path, mime }, dir);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  private async settle(
    job: BuildPdfJob,
    made: { sha256: string; size: number; pageCount: number; previews: DerivativeRow[] },
  ): Promise<void> {
    const { familyId, assetId, blobId } = job;
    const { previews, ...file } = made;
    await this.inFamily(job, async (trx) => {
      const shown = await wanted(trx, job);
      if (!shown) return forget(trx, job);
      await trx
        .insertInto('blob')
        .values({
          ...{ id: blobId, familyId, ...file, mime: PDF },
          ...{ storageKey: blobKey(familyId, blobId), processingStatus: 'ready' },
        })
        .execute();
      for (const preview of previews) await upsertDerivative(trx, familyId, blobId, preview);
      await trx
        .updateTable('asset')
        .set({ pdfVersion: job.version, pdfError: null })
        .where('id', '=', assetId)
        .execute();
      await showFile(trx, familyId, assetId, shown.blobId, blobId);
    });
  }

  private inFamily<T>(job: BuildPdfJob, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
    return this.familyDb.run({ familyId: job.familyId, userId: SYSTEM_ACTOR }, fn);
  }
}

/** Locks the document; what it shows, if it still waits for what this job makes. */
async function wanted(
  trx: Transaction<DB>,
  job: BuildPdfJob,
): Promise<{ blobId: string } | undefined> {
  const asset = await trx
    .selectFrom('asset')
    .select(['blobId', 'pagesVersion', 'pdfVersion'])
    .where('id', '=', job.assetId)
    .forUpdate()
    .executeTakeFirst();
  return asset?.pagesVersion === job.version && asset.pdfVersion !== job.version
    ? asset
    : undefined;
}

async function sourceOf(trx: Transaction<DB>, documentId: string): Promise<Source> {
  const pages = await trx
    .selectFrom('asset')
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .select(['blob.id', 'blob.storageKey', 'blob.mime'])
    .where('asset.pageOf', '=', documentId)
    .orderBy('asset.pageNumber')
    .execute();
  const previews = await trx
    .selectFrom('blobDerivative')
    .select(['kind', 'storageKey', 'mime', 'size', 'width', 'height'])
    .where('blobId', '=', pages[0]!.id)
    .where('kind', 'in', PREVIEWS)
    .execute();
  return {
    pages,
    previews: previews.map((p) => ({ ...p, size: Number(p.size) }) as DerivativeRow),
  };
}

/** Parks the objects of a PDF that is not shown; one that is has its blob, and stays. */
async function forget(trx: Transaction<DB>, { familyId, blobId }: BuildPdfJob): Promise<void> {
  const shown = await trx
    .selectFrom('blob')
    .select('id')
    .where('id', '=', blobId)
    .executeTakeFirst();
  if (shown) return;
  await orphanKeys(trx, familyId, [
    blobKey(familyId, blobId),
    ...PREVIEWS.map((kind) => derivativeKey(familyId, blobId, kind)),
  ]);
}
