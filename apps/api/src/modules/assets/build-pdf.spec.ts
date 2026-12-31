import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage, blobKey, derivativeKey } from '../storage/index.js';
import { BuildPdf } from './build-pdf.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { BUILD_PDF, type BuildPdfJob, RENDER_EDITS, type RenderEditsJob } from './jobs.js';
import { PdfjsRenderer } from './media/pdf-renderer.js';
import { pagesChanged, pdfState, requestPdf } from './pdf-request.js';
import { type Person, peopleKit } from './people.testing.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
import { startArchiveApp, uploadAs } from './testing.js';

const KINDS = ['thumb_256', 'thumb_512', 'preview_1440'] as const;

// The job against real Postgres and Garage; the handler is called directly.
describe('BuildPdf', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let storage: BlobStorage;
  let build: BuildPdf;
  const { newFamily, joined, inFamily } = peopleKit(() => ({ app, db, auth }));

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    storage = app.get(BLOB_STORAGE);
    build = app.get(BuildPdf);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => app.close());

  const jobsFor = async (assetId: string) =>
    (
      await sql<{ data: BuildPdfJob; wait: number }>`select data,
          extract(epoch from start_after - created_on)::float as wait from pgboss.job
        where name = ${BUILD_PDF} and data->>'assetId' = ${assetId} order by created_on, id`.execute(
        db,
      )
    ).rows;
  const change = (who: Person, id: string, run = pagesChanged) =>
    inFamily(who, (trx) => run(trx, app.get(JobsService), who.ctx.familyId, id));
  const lastJob = async (id: string) => (await jobsFor(id)).at(-1)!.data;
  const asset = (who: Person, id: string) =>
    inFamily(who, (trx) =>
      trx
        .selectFrom('asset')
        .selectAll()
        .select(pdfState.as('pdf'))
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );
  const blob = (who: Person, id: string) =>
    inFamily(who, (trx) =>
      trx.selectFrom('blob').selectAll().where('id', '=', id).executeTakeFirst(),
    );
  const parked = (who: Person) =>
    inFamily(who, async (trx) =>
      (await trx.selectFrom('orphanObject').select('storageKey').execute()).map(
        (o) => o.storageKey,
      ),
    );
  const keysOf = (who: Person, blobId: string) => [
    blobKey(who.ctx.familyId, blobId),
    ...KINDS.map((kind) => derivativeKey(who.ctx.familyId, blobId, kind)),
  ];

  /** Two processed pictures, the first higher than wide, in a document not made into a PDF yet. */
  async function two(who?: Person) {
    who ??= await newFamily().person();
    const pages = [];
    for (const [name, mime] of [
      ['exif-orient6.jpg', 'image/jpeg'],
      ['ocr-photo.jpg', 'image/jpeg'],
    ] as const) {
      const p = await uploadAs(app, who, name, mime);
      await app.get(ProcessBlob).run({ familyId: who.ctx.familyId, blobId: p.blobId });
      pages.push(p);
    }
    const doc = await joined(who, pages, { title: 'ID card' });
    return { who, id: doc.id, pages };
  }

  it('makes a PDF of the pages and shows it, with the first page as its picture', async () => {
    const { who, id, pages } = await two();
    await change(who, id, requestPdf);
    const [job] = await jobsFor(id);
    expect(job!.data).toEqual({
      ...{ familyId: who.ctx.familyId, assetId: id, version: 1, blobId: expect.any(String) },
    });
    expect(job!.wait).toBeCloseTo(2, 1);
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', blobId: pages[0]!.blobId });

    await build.run(job!.data);

    const { blobId } = job!.data;
    expect(await asset(who, id)).toMatchObject({
      ...{ pdf: 'ready', blobId, pagesVersion: 1, pdfVersion: 1, pdfError: null },
      ...{ pictureVersion: 1, status: 'ready', originalBlobId: null },
    });
    const made = (await blob(who, blobId))!;
    expect(made).toMatchObject({
      ...{ mime: 'application/pdf', pageCount: 2, processingStatus: 'ready' },
    });
    const bytes = await buffer(await storage.read(made.storageKey));
    expect(Number(made.size)).toBe(bytes.length);
    expect((await storage.head(made.storageKey))!.size).toBe(bytes.length);
    const path = join(await mkdtemp(join(tmpdir(), 'built-')), 'x.pdf');
    await writeFile(path, bytes);
    const sheets = [];
    for await (const { image } of new PdfjsRenderer().pages(path, 1, 9)) sheets.push(image!);
    expect(sheets.map((s) => s.width > s.height)).toEqual([false, true]);

    for (const kind of KINDS) {
      const [own, first] = await Promise.all(
        [blobId, pages[0]!.blobId].map(async (of) =>
          buffer(await storage.read(derivativeKey(who.ctx.familyId, of, kind))),
        ),
      );
      expect(own!.equals(first!), kind).toBe(true);
    }
    await who.get(`/assets/${id}/thumb?size=256`).expect(302);
    // The first page still has its own file.
    expect(await blob(who, pages[0]!.blobId)).toBeDefined();
    expect(await parked(who)).toEqual([]);
  });

  it('makes nothing for a version that is gone, or made already', async () => {
    const { who, id } = await two();
    await change(who, id, requestPdf);
    await change(who, id);
    const [first, second] = (await jobsFor(id)).map((j) => j.data);
    expect(second!.version).toBe(2);
    await build.run(first!);
    expect(await blob(who, first!.blobId)).toBeUndefined();
    expect(await storage.head(blobKey(who.ctx.familyId, first!.blobId))).toBeNull();
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pdfVersion: null });

    await build.run(second!);
    await build.run(second!);
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready', pictureVersion: 1 });
    expect(await parked(who)).not.toContain(blobKey(who.ctx.familyId, second!.blobId));
  });

  it('throws away a PDF overtaken while it was made', async () => {
    const { who, id } = await two();
    await change(who, id);
    const job = await lastJob(id);
    const put = storage.putStream.bind(storage);
    vi.spyOn(storage, 'putStream').mockImplementationOnce(async (...args) => {
      const done = await put(...args);
      await change(who, id);
      return done;
    });
    await build.run(job);
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pagesVersion: 3 });
    expect(await blob(who, job.blobId)).toBeUndefined();
    expect(await parked(who)).toEqual(expect.arrayContaining(keysOf(who, job.blobId)));
  });

  it('drops the PDF made before', async () => {
    const { who, id } = await two();
    await change(who, id);
    const first = await lastJob(id);
    await build.run(first);
    await change(who, id);
    const second = await lastJob(id);
    // The one there stays shown until then, though nobody may download it.
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', blobId: first.blobId });
    await build.run(second);
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready', blobId: second.blobId });
    expect(await blob(who, first.blobId)).toBeUndefined();
    expect((await parked(who)).sort()).toEqual(keysOf(who, first.blobId).sort());
  });

  it('says so when the last attempt fails, and makes it when asked again', async () => {
    const { who, id, pages } = await two();
    await change(who, id);
    const job = await lastJob(id);
    const read = storage.read.bind(storage);
    const broken = vi.spyOn(storage, 'read').mockImplementation(async (key) => {
      if (key.includes(pages[1]!.blobId)) throw new Error('gone');
      return read(key);
    });
    await expect(build.run(job, { retryCount: 0, retryLimit: 3 } as never)).rejects.toThrow('gone');
    expect(await asset(who, id)).toMatchObject({ pdf: 'making' });
    await build.run(job, { retryCount: 3, retryLimit: 3 } as never);
    expect(await asset(who, id)).toMatchObject({ pdf: 'failed', pdfError: 'PDF_FAILED' });
    expect((await who.get(`/assets/${id}/original`).expect(404)).body.code).toBe('PDF_NOT_READY');

    broken.mockRestore();
    await change(who, id);
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pdfError: null });
    await build.run(await lastJob(id));
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready' });
  });

  it('follows the turns of its pages', async () => {
    const { who, id, pages } = await two();
    await change(who, id);
    await build.run(await lastJob(id));
    const page = pages[1]!.id;
    const turnJob = async () =>
      (
        await sql<{ data: RenderEditsJob }>`select data from pgboss.job where name = ${RENDER_EDITS}
          and data->>'assetId' = ${page} order by created_on desc limit 1`.execute(db)
      ).rows[0]!.data;

    await who.put(`/assets/${page}/edits`, { turn: 90 }).expect(200);
    // Asked for is as good as done: the PDF there is an old one.
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pagesVersion: 2, pdfVersion: 2 });
    expect(await jobsFor(id)).toHaveLength(1);
    await app.get(RenderEdits).run(await turnJob());
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pagesVersion: 3 });
    await build.run(await lastJob(id));
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready' });
    // A page's text is read, as a document's.
    expect(await blob(who, (await asset(who, page)).blobId)).toMatchObject({
      textStatus: 'pending',
    });

    // Back to the uploaded file: at once, without a job for a copy.
    await who.put(`/assets/${page}/edits`, { turn: 0 }).expect(200);
    expect(await asset(who, id)).toMatchObject({ pdf: 'making', pagesVersion: 4 });

    // Taken back before the copy was made: nothing has changed.
    await build.run(await lastJob(id));
    await who.put(`/assets/${page}/edits`, { turn: 180 }).expect(200);
    await who.put(`/assets/${page}/edits`, { turn: 0 }).expect(200);
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready', pagesVersion: 4 });
  });

  it('is ready again when a turn could not be made', async () => {
    const { who, id, pages } = await two();
    await change(who, id);
    await build.run(await lastJob(id));
    const page = pages[1]!.id;
    await who.put(`/assets/${page}/edits`, { turn: 90 }).expect(200);
    const { rows } = await sql<{ data: RenderEditsJob }>`select data from pgboss.job
      where name = ${RENDER_EDITS} and data->>'assetId' = ${page}`.execute(db);
    vi.spyOn(storage, 'read').mockRejectedValue(new Error('gone'));
    await app.get(RenderEdits).run(rows[0]!.data, { retryCount: 3, retryLimit: 3 } as never);
    expect(await asset(who, id)).toMatchObject({ pdf: 'ready', pagesVersion: 2 });
  });

  it('shows the first page as it is until there is a PDF', async () => {
    const { who, id, pages } = await two();
    const page = pages[0]!.id;
    await who.put(`/assets/${page}/edits`, { turn: 90 }).expect(200);
    const { rows } = await sql<{ data: RenderEditsJob }>`select data from pgboss.job
      where name = ${RENDER_EDITS} and data->>'assetId' = ${page}`.execute(db);
    await app.get(RenderEdits).run(rows[0]!.data);
    const { blobId } = await asset(who, page);
    expect(blobId).toBe(rows[0]!.data.blobId);
    expect(await asset(who, id)).toMatchObject({ blobId, pictureVersion: 1, pdfVersion: null });
    await who.put(`/assets/${page}/edits`, { turn: 0 }).expect(200);
    expect(await asset(who, id)).toMatchObject({ blobId: pages[0]!.blobId, pictureVersion: 2 });
    expect(await blob(who, blobId)).toBeUndefined();
  });

  it('is not turned itself, before there is a PDF or after', async () => {
    const { who, id } = await two();
    const refused = { code: 'EDIT_NOT_SUPPORTED', params: { id } };
    expect((await who.put(`/assets/${id}/edits`, { turn: 90 }).expect(409)).body).toEqual(refused);
    await change(who, id);
    await build.run(await lastJob(id));
    expect((await who.put(`/assets/${id}/edits`, { turn: 90 }).expect(409)).body).toEqual(refused);
  });

  it('is asked for at night when its job got lost, but not after a failure', async () => {
    const [lost, waiting, failed] = [await two(), await two(), await two()];
    await change(waiting.who, waiting.id);
    await inFamily(failed.who, (trx) =>
      trx
        .updateTable('asset')
        .set({ pdfError: 'PDF_FAILED' })
        .where('id', '=', failed.id)
        .execute(),
    );
    await app.get(CleanupUploads).run();
    expect(await jobsFor(lost.id)).toHaveLength(1);
    expect(await jobsFor(waiting.id)).toHaveLength(1);
    expect(await jobsFor(failed.id)).toHaveLength(0);
    await build.run(await lastJob(lost.id));
    expect(await asset(lost.who, lost.id)).toMatchObject({ pdf: 'ready' });
  });

  it('downloads under its title, and never as an old PDF', async () => {
    const { who, id, pages } = await two();
    const refused = { code: 'PDF_NOT_READY', params: {} };
    for (const path of ['original', 'file', 'original?inline=1']) {
      expect((await who.get(`/assets/${id}/${path}`).expect(404)).body, path).toEqual(refused);
    }
    await change(who, id);
    await build.run(await lastJob(id));
    for (const [path, kind] of [
      ['original', 'attachment'],
      ['file', 'attachment'],
      ['original?inline=1', 'inline'],
    ] as const) {
      const { headers } = await who.get(`/assets/${id}/${path}`).expect(302);
      const answer = await fetch(headers['location']!);
      expect(answer.headers.get('content-disposition'), path).toBe(
        `${kind}; filename="ID card.pdf"; filename*=UTF-8''ID%20card.pdf`,
      );
      expect(answer.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await answer.arrayBuffer()).toString('latin1', 0, 5)).toBe('%PDF-');
    }
    await change(who, id);
    expect((await who.get(`/assets/${id}/original`).expect(404)).body).toEqual(refused);
    const { headers } = await who.get(`/assets/${pages[0]!.id}/original`).expect(302);
    const answer = await fetch(headers['location']!);
    expect(answer.headers.get('content-disposition')).toContain('exif-orient6.jpg');
  });
});
