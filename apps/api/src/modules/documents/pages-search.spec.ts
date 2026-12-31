import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { TextSafetyNet } from '../assets/text-safety-net.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type DocumentBody, type Person, documentKit, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, document, joined, pageText, inFamily } = documentKit(() => ({
  ...{ app, db, auth },
}));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const search = async (who: Person, q: string) =>
  (await who.get(`/documents?q=${encodeURIComponent(q)}`).expect(200)).body.items as DocumentBody[];
const textOf = async (who: Person, id: string) =>
  (await who.get(`/documents/${id}`).expect(200)).body.text as unknown;

/** A document of two photos with this text on them. */
async function twoSides(who: Person, front: string, back: string, title = 'ID card') {
  const doc = await joined(who, [{}, {}], { title });
  await pageText(who, doc.pages[0]!.blobId, [front]);
  await pageText(who, doc.pages[1]!.blobId, [back]);
  return doc;
}
const setBlob = (who: Person, id: string, change: object) =>
  inFamily(who, (trx) => trx.updateTable('blob').set(change).where('id', '=', id).execute());
/** As the job leaves it: the document shows its PDF. Returns the blob of that. */
const withPdf = async (who: Person, id: string) => {
  const pdf = await seed(who, { mime: 'application/pdf' });
  await inFamily(who, async (trx) => {
    await trx
      .updateTable('asset')
      .set({ blobId: pdf.blobId, pdfVersion: 1 })
      .where('id', '=', id)
      .execute();
    await trx.deleteFrom('asset').where('id', '=', pdf.id).execute();
  });
  return pdf.blobId;
};
const asked = async (blobId: string) =>
  (
    await sql`select 1 from pgboss.job where name = 'asset.extract-text'
      and data->>'blobId' = ${blobId}`.execute(db)
  ).rows.length;

describe('searching the pages of a document', () => {
  it('finds a word on the second page', async () => {
    const who = await newFamily().person();
    const doc = await twoSides(who, 'Имя и фамилия', 'Адрес места жительства');
    await document(who, { title: 'Other' });
    const [found, ...rest] = await search(who, 'адреса');
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ id: doc.id, match: { page: 2, morePages: 0 } });
    expect(found!.match!.text).toBe('Адрес места жительства');
    expect(found!.match!.highlights).toEqual([[0, 5]]);
  });

  it('finds words spread over two pages', async () => {
    const who = await newFamily().person();
    const doc = await twoSides(who, 'alpha', 'beta alpha gamma');
    const [found] = await search(who, 'alpha gamma');
    expect(found).toMatchObject({ id: doc.id, match: { page: 2, morePages: 1 } });
    expect(await search(who, 'alpha delta')).toEqual([]);
    const apart = await twoSides(who, 'one', 'two');
    expect((await search(who, 'one two')).map((d) => d.id)).toEqual([apart.id]);
  });

  it('knows the page after it was moved', async () => {
    const who = await newFamily().person();
    const doc = await twoSides(who, 'front', 'back');
    const [a, b] = doc.pages.map((p) => p.id);
    await who.put(`/documents/${doc.id}/pages`, { assetIds: [b, a] }).expect(200);
    expect((await search(who, 'back'))[0]!.match).toMatchObject({ page: 1, text: 'back' });
    expect(await asked(doc.pages[1]!.blobId)).toBe(0);
  });

  it('finds each document once', async () => {
    const who = await newFamily().person();
    const doc = await twoSides(who, 'front', 'back');
    // Its first page's file is its own for now; then the PDF, should that ever be read.
    expect(await search(who, 'front')).toMatchObject([{ match: { page: 1, morePages: 0 } }]);
    await pageText(who, await withPdf(who, doc.id), ['front back', 'other']);
    expect(await search(who, 'back')).toMatchObject([{ match: { page: 2, morePages: 0 } }]);
    expect(await search(who, 'other')).toEqual([]);
    // Its words belong to it alone, not to the pages one cannot see.
    const stranger = await newFamily().person();
    expect(await search(stranger, 'back')).toEqual([]);
  });

  it('adds up what was read', async () => {
    const who = await newFamily().person();
    const doc = await twoSides(who, 'front', '  ');
    const back = doc.pages[1]!.blobId;
    expect(await textOf(who, doc.id)).toEqual({ status: 'ready', pagesRead: 2, pagesWithText: 1 });
    const none = { pagesRead: null, pagesWithText: null };
    await setBlob(who, back, { textStatus: 'pending', textPages: null });
    expect(await textOf(who, doc.id)).toEqual({ status: 'pending', ...none });
    await setBlob(who, back, { textStatus: 'failed' });
    expect(await textOf(who, doc.id)).toEqual({ status: 'ready', pagesRead: 1, pagesWithText: 1 });
    await setBlob(who, doc.pages[0]!.blobId, { textStatus: 'failed', textPages: null });
    expect(await textOf(who, doc.id)).toEqual({ status: 'failed', ...none });
    await setBlob(who, back, { textStatus: null });
    expect(await textOf(who, doc.id)).toEqual({ status: null, ...none });
  });

  it('reads pages, never the made PDF', async () => {
    const who = await newFamily().person();
    const doc = await joined(who, [{}, {}]);
    const pdf = await withPdf(who, doc.id);
    const gone = await joined(who, [{}, {}], { deleted: true });
    const photo = await seed(who);
    await app.get(TextSafetyNet).run();
    const jobs = async (ids: string[]) => Promise.all(ids.map(asked));
    expect(await jobs(doc.pages.map((p) => p.blobId))).toEqual([1, 1]);
    expect(await jobs([pdf, photo.blobId, ...gone.pages.map((p) => p.blobId)])).toEqual([
      ...[0, 0, 0, 0],
    ]);
  });
});
