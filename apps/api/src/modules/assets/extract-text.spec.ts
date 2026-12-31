import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE } from '../storage/index.js';
import { ExtractText } from './extract-text.js';
import { EXTRACT_TEXT, RENDER_EDITS, type RenderEditsJob } from './jobs.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER } from './media/heif-decoder.js';
import type { OcrEngine } from './media/ocr.js';
import { PDF_RENDERER, PdfPageError, type PdfRenderer } from './media/pdf-renderer.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
import { requestCopy } from './show-picture.js';
import { fixture, startArchiveApp, storedFixture } from './testing.js';

/** A stand-in for tesseract: says which call it was, and may act first. */
class FakeOcr implements OcrEngine {
  calls: unknown[] = [];
  before: () => Promise<void> = async () => {};
  async recognize(image: unknown): Promise<string> {
    this.calls.push(image);
    await this.before();
    return `ocr text of call ${this.calls.length}`;
  }
}

// The text job against real Postgres and Garage, with a fake OCR engine; handlers called directly.
describe('ExtractText', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyDb: FamilyDb;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    familyDb = app.get(FamilyDb);
  });
  afterAll(() => app.close());

  const extractor = (ocr: OcrEngine) =>
    new ExtractText(
      familyDb,
      app.get(BLOB_STORAGE),
      app.get(ExifToolHost),
      app.get(HEIF_DECODER),
      app.get(PDF_RENDERER),
      ocr,
    );

  /** A processed document whose text was asked for. */
  async function pendingDocument(name: string, mime: string) {
    const s = await storedFixture(app, db, auth, name, mime, { kind: 'document' });
    await app.get(ProcessBlob).run(s.job);
    await familyDb.run(s.ctx, (trx) =>
      trx
        .updateTable('blob')
        .set({ textStatus: 'pending', textRequestedAt: new Date() })
        .where('id', '=', s.blobId)
        .execute(),
    );
    return s;
  }

  const pages = (ctx: FamilyContext, blobId: string) =>
    familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('blobPageText')
        .select(['page', 'text', 'source'])
        .where('blobId', '=', blobId)
        .orderBy('page')
        .execute(),
    );
  const blob = (ctx: FamilyContext, blobId: string) =>
    familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('blob')
        .select(['textStatus', 'textError', 'textPages'])
        .where('id', '=', blobId)
        .executeTakeFirst(),
    );

  it('reads a text PDF from its layer, page by page', async () => {
    const s = await pendingDocument('text.pdf', 'application/pdf');
    const ocr = new FakeOcr();
    await extractor(ocr).run(s.job);
    const rows = await pages(s.ctx, s.blobId);
    expect(rows.map((r) => [r.page, r.source])).toEqual([
      [1, 'layer'],
      [2, 'layer'],
    ]);
    expect(rows[0]!.text).toContain('Swarm Keeper');
    expect(await blob(s.ctx, s.blobId)).toEqual({
      textStatus: 'ready',
      textError: null,
      textPages: 2,
    });
    expect(ocr.calls).toHaveLength(0);
  });

  it('OCRs a page with no text layer', async () => {
    const s = await pendingDocument('scan.pdf', 'application/pdf');
    await extractor(new FakeOcr()).run(s.job);
    expect(await pages(s.ctx, s.blobId)).toEqual([
      { page: 1, text: 'ocr text of call 1', source: 'ocr' },
    ]);
  });

  it('OCRs an image document as page 1', async () => {
    const s = await pendingDocument('exif-orient6.jpg', 'image/jpeg');
    const ocr = new FakeOcr();
    await extractor(ocr).run(s.job);
    expect(await pages(s.ctx, s.blobId)).toEqual([
      { page: 1, text: 'ocr text of call 1', source: 'ocr' },
    ]);
    expect(ocr.calls).toEqual([{ path: expect.any(String) }]);
    expect((await blob(s.ctx, s.blobId))?.textPages).toBe(1);
  });

  it('reads at most 100 pages', async () => {
    const s = await pendingDocument('long.pdf', 'application/pdf');
    await extractor(new FakeOcr()).run(s.job);
    const rows = await pages(s.ctx, s.blobId);
    expect(rows).toHaveLength(100);
    expect(rows.at(-1)!.page).toBe(100);
    expect((await blob(s.ctx, s.blobId))?.textPages).toBe(100);
  });

  it('a retry resumes after the last page written', async () => {
    const s = await pendingDocument('text.pdf', 'application/pdf');
    await familyDb.run(s.ctx, (trx) =>
      trx
        .insertInto('blobPageText')
        .values({
          blobId: s.blobId,
          familyId: s.ctx.familyId,
          page: 1,
          text: 'written before',
          source: 'layer',
        })
        .execute(),
    );
    await extractor(new FakeOcr()).run(s.job);
    const rows = await pages(s.ctx, s.blobId);
    expect(rows.map((r) => r.text)).toEqual(['written before', expect.stringContaining('Page 2')]);
    expect((await blob(s.ctx, s.blobId))?.textPages).toBe(2);
  });

  it.each([null, 'ready', 'failed'] as const)(
    'skips a blob whose text status is %s',
    async (status) => {
      const s = await pendingDocument('scan.pdf', 'application/pdf');
      await familyDb.run(s.ctx, (trx) =>
        trx.updateTable('blob').set({ textStatus: status }).where('id', '=', s.blobId).execute(),
      );
      const ocr = new FakeOcr();
      await extractor(ocr).run(s.job);
      expect(await pages(s.ctx, s.blobId)).toEqual([]);
      expect(ocr.calls).toHaveLength(0);
    },
  );

  it('a blob purged mid-job writes nothing and ends', async () => {
    const s = await pendingDocument('scan.pdf', 'application/pdf');
    const ocr = new FakeOcr();
    ocr.before = () =>
      familyDb.run(s.ctx, async (trx) => {
        await trx.deleteFrom('blobDerivative').where('blobId', '=', s.blobId).execute();
        await trx.deleteFrom('asset').where('blobId', '=', s.blobId).execute();
        await trx.deleteFrom('blob').where('id', '=', s.blobId).execute();
      });
    await expect(extractor(ocr).run(s.job)).resolves.toBeUndefined();
    expect(await pages(s.ctx, s.blobId)).toEqual([]);
    expect(await blob(s.ctx, s.blobId)).toBeUndefined();
  });

  it('fails for good on the last attempt, and is retried before it', async () => {
    const s = await pendingDocument('scan.pdf', 'application/pdf');
    const ocr = new FakeOcr();
    ocr.before = () => Promise.reject(new Error('tesseract crashed'));
    await expect(extractor(ocr).run(s.job, { retryCount: 0, retryLimit: 3 })).rejects.toThrow(
      'tesseract crashed',
    );
    expect((await blob(s.ctx, s.blobId))?.textStatus).toBe('pending');
    await extractor(ocr).run(s.job, { retryCount: 3, retryLimit: 3 });
    expect(await blob(s.ctx, s.blobId)).toEqual({
      textStatus: 'failed',
      textError: 'TEXT_FAILED',
      textPages: null,
    });
  });

  it('a page that cannot be rendered in time is left blank, and the rest is read', async () => {
    const s = await pendingDocument('text.pdf', 'application/pdf');
    const asked: number[] = [];
    const stuck: PdfRenderer = {
      firstPage: () => Promise.reject(new Error('unused')),
      async *pages(_path, from, to) {
        asked.push(from);
        for (let page = from; page <= to; page++) {
          if (page === 2 && from <= 2) throw new PdfPageError('PDF_TIMEOUT', 2);
          yield { page, pageCount: 3, text: `page ${page}`, image: null };
        }
      },
    };
    await familyDb.run(s.ctx, (trx) =>
      trx.updateTable('blob').set({ pageCount: 3 }).where('id', '=', s.blobId).execute(),
    );
    await new ExtractText(
      familyDb,
      app.get(BLOB_STORAGE),
      app.get(ExifToolHost),
      app.get(HEIF_DECODER),
      stuck,
      new FakeOcr(),
    ).run(s.job, { retryCount: 0, retryLimit: 3 });
    expect(asked).toEqual([1, 3]);
    expect((await pages(s.ctx, s.blobId)).map((p) => [p.page, p.text])).toEqual([
      [1, 'page 1'],
      [2, ''],
      [3, 'page 3'],
    ]);
    expect(await blob(s.ctx, s.blobId)).toMatchObject({ textStatus: 'ready', textPages: 3 });
  });

  it('drops NUL characters a text layer may hold', async () => {
    const s = await pendingDocument('text.pdf', 'application/pdf');
    const nul: PdfRenderer = {
      firstPage: () => Promise.reject(new Error('unused')),
      async *pages() {
        yield { page: 1, pageCount: 1, text: 'Pass\u0000port', image: null };
      },
    };
    const ocr = new FakeOcr();
    await new ExtractText(
      familyDb,
      app.get(BLOB_STORAGE),
      app.get(ExifToolHost),
      app.get(HEIF_DECODER),
      nul,
      ocr,
    ).run(s.job);
    expect((await pages(s.ctx, s.blobId))[0]?.text).toBe('Passport');
  });

  it('reads a document again once its picture is turned', async () => {
    const lying = await sharp(fixture('ocr-photo.jpg')).rotate(270).jpeg().toBuffer();
    const s = await storedFixture(app, db, auth, lying, 'image/jpeg', { kind: 'document' });
    await app.get(ProcessBlob).run(s.job);
    // Reads only what lies the right way.
    const upright = await sharp(fixture('ocr-photo.jpg')).metadata();
    const ocr: OcrEngine = {
      recognize: async (image) => {
        const { width, height } = await sharp((image as { path: string }).path).metadata();
        return width > height === upright.width > upright.height ? 'passport' : '';
      },
    };
    const read = async () => {
      const { blobId } = await familyDb.run(s.ctx, (trx) =>
        trx
          .selectFrom('asset')
          .select('blobId')
          .where('id', '=', s.assetId)
          .executeTakeFirstOrThrow(),
      );
      await extractor(ocr).run({ familyId: s.ctx.familyId, blobId });
      return (await pages(s.ctx, blobId)).map((p) => p.text);
    };
    expect(await read()).not.toContain('passport');
    const jobsOf = async <T>(name: string) =>
      (
        await sql<{ data: T }>`select data from pgboss.job
          where name = ${name} and data->>'familyId' = ${s.ctx.familyId}
          order by created_on`.execute(db)
      ).rows.map((r) => r.data);
    await familyDb.run(s.ctx, (trx) =>
      requestCopy(trx, app.get(JobsService), s.ctx.familyId, s.assetId, { turn: 90 }),
    );
    const [job] = await jobsOf<RenderEditsJob>(RENDER_EDITS);
    await app.get(RenderEdits).run(job!);
    expect(await jobsOf(EXTRACT_TEXT)).toContainEqual({
      familyId: s.ctx.familyId,
      blobId: job!.blobId,
    });
    expect(await read()).toEqual(['passport']);
  });
});
