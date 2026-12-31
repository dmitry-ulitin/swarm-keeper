import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { copyMade, jobsOf } from '../assets/pages.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type DocumentBody, type Person, documentKit, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = documentKit(() => ({ app, db, auth }));
const { newFamily, seed, joined, seedTags, seedPerson, seedFace, inFamily } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const add = (who: Person, id: string, assetIds: string[], at?: unknown) =>
  who.post(`/documents/${id}/pages`, { assetIds, at });
const order = (who: Person, id: string, assetIds: string[]) =>
  who.put(`/documents/${id}/pages`, { assetIds });
const takeOut = (who: Person, id: string, page: string) =>
  who.del(`/documents/${id}/pages/${page}`);
const split = (who: Person, id: string) => who.post(`/documents/${id}/split`);

const read = async (who: Person, id: string) =>
  (await who.get(`/documents/${id}`).expect(200)).body as DocumentBody;
const pageIds = (doc: DocumentBody) => doc.pages!.map((p) => p.id);
const row = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('asset').selectAll().where('id', '=', id).executeTakeFirst(),
  );
const setRow = (who: Person, id: string, change: object) =>
  inFamily(who, (trx) => trx.updateTable('asset').set(change).where('id', '=', id).execute());
const audits = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx
      .selectFrom('auditEvent')
      .select(['action', 'params'])
      .where('targetId', '=', id)
      .orderBy('id')
      .execute(),
  );
const tombstone = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('tombstone').select('entityId').where('entityId', '=', id).execute(),
  );
const photos = async (who: Person) =>
  ((await who.get('/timeline').expect(200)).body.items as { id: string }[]).map((i) => i.id);
const papers = async (who: Person) =>
  ((await who.get('/documents').expect(200)).body.items as { id: string }[]).map((i) => i.id);

/** As the job leaves it: the document shows a PDF. Returns the storage key of that. */
const withPdf = (who: Person, id: string) =>
  inFamily(who, async (trx) => {
    const storageKey = `test/${randomUUID()}`;
    const blob = await trx
      .insertInto('blob')
      .values({
        ...{ familyId: who.ctx.familyId, size: 50, mime: 'application/pdf', storageKey },
        ...{ sha256: randomUUID().replaceAll('-', '').repeat(2), processingStatus: 'ready' },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('asset')
      .set({ blobId: blob.id, pdfVersion: sql`pages_version` })
      .where('id', '=', id)
      .execute();
    return storageKey;
  });

describe('POST /documents/:id/pages', () => {
  it('adds at the end, or where asked', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}]);
    const [a, b] = pages.map((p) => p.id);
    const [c, d, e] = [await seed(who), await seed(who), await seed(who)];
    await seedTags(who, c.id, ['added']);
    const first = (await add(who, id, [c.id]).expect(200)).body as DocumentBody;
    expect(first).toMatchObject({ id, pageCount: 3, tags: [], pdf: 'making' });
    expect(pageIds(first)).toEqual([a, b, c.id]);
    const second = (await add(who, id, [d.id], 1).expect(200)).body as DocumentBody;
    expect(pageIds(second)).toEqual([d.id, a, b, c.id]);
    const third = (await add(who, id, [e.id], 5).expect(200)).body as DocumentBody;
    expect(pageIds(third)).toEqual([d.id, a, b, c.id, e.id]);
    expect(third.pages!.map((p) => p.number)).toEqual([1, 2, 3, 4, 5]);
    // The first page is the cover until there is a PDF.
    expect((await row(who, id))!.blobId).toBe(d.blobId);
    expect((await jobsOf(db, id)).map((j) => j.version)).toEqual([2, 3, 4]);
    expect(await audits(who, id)).toEqual(
      Array.from({ length: 3 }, () => ({ action: 'document.pages', params: { change: 'add' } })),
    );

    const f = await seed(who);
    for (const at of [0, 7, 1.5, '1', null]) {
      const { body } = await add(who, id, [f.id], at).expect(400);
      expect(body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'at' } });
    }
    await add(who, id, []).expect(400);
    const { body } = await add(who, id, [a!]).expect(409);
    expect(body).toEqual({ code: 'PAGE_NOT_SUPPORTED', params: { id: a } });
    expect((await row(who, f.id))!.kind).toBe('photo');
  });

  it('stops at a hundred', async () => {
    const who = await newFamily().person();
    const { id } = await joined(
      who,
      Array.from({ length: 99 }, () => ({})),
    );
    const [a, b] = [await seed(who), await seed(who)];
    const { body } = await add(who, id, [a.id, b.id]).expect(409);
    expect(body).toEqual({ code: 'TOO_MANY_PAGES', params: { max: 100 } });
    expect((await add(who, id, [a.id]).expect(200)).body.pageCount).toBe(100);
  });

  it('makes a document with pages of a one-picture one', async () => {
    const who = await newFamily().person();
    const anna = await seedPerson(who, 'Anna');
    const front = await kit.document(who, { mime: 'image/jpeg', title: 'ID card' });
    await who
      .patch(`/documents/${front.id}`, { date: '2020-02-03', tagNames: ['id'], personIds: [anna] })
      .expect(200);
    const back = await seed(who);
    const { body } = await add(who, front.id, [back.id]).expect(200);
    expect(body.id).not.toBe(front.id);
    expect(body).toMatchObject({
      ...{ title: 'ID card', date: '2020-02-03', tags: ['id'], people: [{ name: 'Anna' }] },
    });
    expect(pageIds(body)).toEqual([front.id, back.id]);
    expect((await read(who, front.id)).id).toBe(body.id);
    expect(await papers(who)).toEqual([body.id]);

    const other = await kit.document(who, { mime: 'image/jpeg' });
    const before = await seed(who);
    expect(
      pageIds((await add(who, other.id, [before.id], 1).expect(200)).body as DocumentBody),
    ).toEqual([before.id, other.id]);

    const pdf = await kit.document(who);
    const more = await seed(who);
    expect((await add(who, pdf.id, [more.id]).expect(409)).body).toEqual({
      ...{ code: 'PAGE_NOT_SUPPORTED', params: { id: pdf.id } },
    });
    const single = await kit.document(who, { mime: 'image/jpeg' });
    await add(who, single.id, [single.id]).expect(409);
    await add(who, single.id, [more.id], 3).expect(400);
  });

  it('gives an added picture the document’s visibility', async () => {
    const who = await newFamily().person();
    const { id } = await joined(who, [{}, {}]);
    const hidden = await seed(who, { visibility: 'private' });
    await add(who, id, [hidden.id]).expect(200);
    expect(await row(who, hidden.id)).toMatchObject({
      ...{ kind: 'page', visibility: 'family' },
      pageBefore: { kind: 'photo', visibility: 'private' },
    });
    expect(await audits(who, hidden.id)).toEqual([
      { action: 'asset.visibility', params: { from: 'private', to: 'family' } },
    ]);
    const single = await kit.document(who, { mime: 'image/jpeg' });
    const other = await seed(who, { visibility: 'private' });
    expect((await add(who, single.id, [other.id]).expect(200)).body.visibility).toBe('family');
  });
});

describe('PUT /documents/:id/pages', () => {
  it('puts pages in another order', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}, {}]);
    const [a, b, c] = pages.map((p) => p.id) as [string, string, string];
    const { body } = await order(who, id, [c, a, b]).expect(200);
    expect(pageIds(body)).toEqual([c, a, b]);
    expect((await row(who, id))!.blobId).toBe(pages[2]!.blobId);
    expect(await jobsOf(db, id)).toHaveLength(1);
    expect(await audits(who, id)).toEqual([
      { action: 'document.pages', params: { change: 'move' } },
    ]);
    // As it is already: no new PDF.
    await order(who, id, [c, a, b]).expect(200);
    expect(await jobsOf(db, id)).toHaveLength(1);

    const foreign = await seed(who);
    for (const wrong of [
      [c, a],
      [c, a, a],
      [c, a, b, b],
      [c, a, foreign.id],
      [c, a, b, foreign.id],
    ]) {
      const refused = (await order(who, id, wrong).expect(409)).body;
      expect(refused).toEqual({ code: 'PAGES_CHANGED', params: {} });
    }
    await order(who, id, ['x']).expect(400);
    const single = await kit.document(who);
    await order(who, single.id, [single.id]).expect(409);
    expect(pageIds(await read(who, id))).toEqual([c, a, b]);
  });
});

describe('DELETE /documents/:id/pages/:pageId', () => {
  it('returns a page to where it was', async () => {
    const who = await newFamily().person();
    const photo = await seed(who, { visibility: 'private', name: 'x.jpg' });
    const paper = await kit.document(who, { mime: 'image/jpeg', title: 'Back side' });
    await seedTags(who, photo.id, ['trip']);
    await seedFace(who, photo.id, await seedPerson(who, 'Anna'));
    const album = (await who.post('/albums', { title: 'A', visibility: 'private' }).expect(201))
      .body.id as string;
    await who.post(`/albums/${album}/assets`, { ids: [photo.id] }).expect(200);
    const two = [await seed(who), await seed(who)];
    const doc = (
      await who
        .post('/documents/join', { assetIds: [photo.id, paper.id, ...two.map((p) => p.id)] })
        .expect(201)
    ).body as DocumentBody;
    const version = (await row(who, doc.id))!.pagesVersion!;

    const { body } = await takeOut(who, doc.id, photo.id).expect(200);
    expect(body).toMatchObject({ id: doc.id, pageCount: 3 });
    expect((body as DocumentBody).pages!.map((p) => p.number)).toEqual([1, 2, 3]);
    expect((await row(who, doc.id))!.pagesVersion).toBe(version + 1);
    expect(await row(who, photo.id)).toMatchObject({
      ...{ kind: 'photo', visibility: 'private', pageOf: null, pageNumber: null },
      pageBefore: null,
    });
    expect(await photos(who)).toContain(photo.id);
    const details = (await who.get(`/assets/${photo.id}/details`).expect(200)).body;
    expect(details.tags).toEqual(['trip']);
    const inAlbum = (await who.get(`/albums/${album}/assets`).expect(200)).body.items;
    expect(inAlbum).toHaveLength(1);
    expect(
      await inFamily(who, (trx) =>
        trx.selectFrom('face').select('state').where('assetId', '=', photo.id).execute(),
      ),
    ).toHaveLength(1);

    await takeOut(who, doc.id, paper.id).expect(200);
    expect(await read(who, paper.id)).toMatchObject({ id: paper.id, title: 'Back side' });
    expect(await papers(who)).toEqual(expect.arrayContaining([doc.id, paper.id]));

    const gone = { code: 'NOT_FOUND', params: { id: photo.id } };
    expect((await takeOut(who, doc.id, photo.id).expect(404)).body).toEqual(gone);
  });

  it('gives a page the visibility the document got since', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}, {}]);
    await who.post('/assets/visibility', { ids: [id], visibility: 'private' }).expect(200);
    await takeOut(who, id, pages[0]!.id).expect(200);
    expect(await row(who, pages[0]!.id)).toMatchObject({ kind: 'photo', visibility: 'private' });
  });

  it('is an ordinary document again with one page left', async () => {
    const who = await newFamily().person();
    const anna = await seedPerson(who, 'Anna');
    const { id, pages } = await joined(who, [{ name: 'a.jpg' }, {}], { title: 'ID card' });
    await who
      .patch(`/documents/${id}`, { date: '2020-02-03', tagNames: ['id'], personIds: [anna] })
      .expect(200);
    const key = await withPdf(who, id);
    const left = pages[0]!.id;
    const { body } = await takeOut(who, id, pages[1]!.id).expect(200);
    expect(body).toMatchObject({
      ...{ id: left, title: 'ID card', date: '2020-02-03', tags: ['id'], visibility: 'family' },
      ...{ people: [{ name: 'Anna' }], pages: null, pdf: null, mime: 'image/jpeg' },
      ...{ canArrange: true, canMoveToPhotos: true, edits: { turn: 0 } },
    });
    await who.put(`/assets/${left}/edits`, { turn: 90 }).expect(200);
    expect(await row(who, id)).toBeUndefined();
    expect(await tombstone(who, id)).toHaveLength(1);
    const parked = await inFamily(who, (trx) =>
      trx.selectFrom('orphanObject').select('storageKey').execute(),
    );
    expect(parked).toEqual([{ storageKey: key }]);
    expect(await papers(who)).toEqual([left]);
    expect(await photos(who)).toEqual([pages[1]!.id]);
    await who.get(`/documents/${id}`).expect(404);
  });

  it('drops a page whose file is live elsewhere', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}, {}, {}]);
    const twin = async (page: { blobId: string }) =>
      (await seed(who, { blobId: page.blobId, name: 'twin.jpg' })).id;
    const first = await twin(pages[0]!);
    await takeOut(who, id, pages[0]!.id).expect(200);
    expect(await row(who, pages[0]!.id)).toBeUndefined();
    expect(await tombstone(who, pages[0]!.id)).toHaveLength(1);
    expect(await row(who, first)).toMatchObject({ kind: 'photo', deletedAt: null });

    const second = await twin(pages[1]!);
    const { body } = await split(who, id).expect(200);
    expect(body).toEqual({ assetIds: [second, pages[2]!.id, pages[3]!.id] });
    expect((await photos(who)).sort()).toEqual([first, second, pages[2]!.id, pages[3]!.id].sort());
  });

  it('keeps the document when its last page is live elsewhere', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}], { title: 'ID card' });
    const twin = await seed(who, { blobId: pages[0]!.blobId, visibility: 'private' });
    const { body } = await takeOut(who, id, pages[1]!.id).expect(200);
    expect(body).toMatchObject({ id: twin.id, title: 'ID card', visibility: 'family' });
    expect(await row(who, pages[0]!.id)).toBeUndefined();
    expect(await papers(who)).toEqual([twin.id]);
  });

  it('holds two pages of one file', async () => {
    const who = await newFamily().person();
    const a = await seed(who);
    const { id } = await joined(who, [a, {}]);
    const again = await seed(who, { blobId: a.blobId });
    await add(who, id, [again.id]).expect(200);
    const { assetIds } = (await split(who, id).expect(200)).body as { assetIds: string[] };
    expect(assetIds).toHaveLength(3);
    expect(new Set(assetIds).size).toBe(2);
    expect(await photos(who)).toHaveLength(2);
  });

  it('puts back what was taken out', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}, {}], { title: 'ID card' });
    const [a, b, c] = pages.map((p) => p.id) as [string, string, string];
    await takeOut(who, id, a).expect(200);
    expect(pageIds((await add(who, id, [a], 1).expect(200)).body)).toEqual([a, b, c]);
    await takeOut(who, id, b).expect(200);
    const left = (await takeOut(who, id, a).expect(200)).body as DocumentBody;
    expect(left.id).toBe(c);
    const back = (await add(who, left.id, [a], 1).expect(200)).body as DocumentBody;
    expect(back.title).toBe('ID card');
    expect(pageIds(back)).toEqual([a, c]);
  });

  it('takes a turn asked for along', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{}, {}, {}]);
    const page = pages[1]!.id;
    await who.put(`/assets/${page}/edits`, { turn: 90 }).expect(200);
    await takeOut(who, id, page).expect(200);
    const version = (await row(who, id))!.pagesVersion;
    expect(await read(who, id)).toMatchObject({ pageCount: 2 });
    const job = await copyMade(app, db, who.ctx, page);
    expect(await row(who, page)).toMatchObject({ kind: 'photo', blobId: job.blobId });
    expect((await row(who, id))!.pagesVersion).toBe(version);
  });
});

describe('POST /documents/:id/split', () => {
  it('takes a document apart', async () => {
    const who = await newFamily().person();
    const hidden = await seed(who, { visibility: 'private' });
    const paper = await kit.document(who, { mime: 'image/jpeg', title: 'Mine' });
    await seedTags(who, hidden.id, ['trip']);
    const before = [await row(who, hidden.id), await row(who, paper.id)];
    const doc = (await who.post('/documents/join', { assetIds: [hidden.id, paper.id] }).expect(201))
      .body as DocumentBody;
    const { body } = await split(who, doc.id).expect(200);
    expect(body).toEqual({ assetIds: pageIds(doc) });
    const after = [await row(who, hidden.id), await row(who, paper.id)];
    const still = (rows: typeof after) => rows.map((r) => ({ ...r, updatedAt: null }));
    expect(still(after)).toEqual(still(before));
    expect((await read(who, paper.id)).title).toBe('Mine');
    expect(await photos(who)).toEqual([hidden.id]);
    expect(await row(who, doc.id)).toBeUndefined();
    expect(await tombstone(who, doc.id)).toHaveLength(1);
    expect((await audits(who, doc.id)).map((e) => e.action)).toEqual([
      ...['document.join', 'document.split', 'asset.purge'],
    ]);
    const single = await kit.document(who);
    expect((await split(who, single.id).expect(409)).body.code).toBe('PAGES_CHANGED');
  });
});

describe('changing pages', () => {
  it('takes one change at a time', async () => {
    const who = await newFamily().person();
    for (let round = 0; round < 5; round++) {
      const { id, pages } = await joined(who, [{}, {}, {}, {}]);
      const [a, b, c, d] = pages.map((p) => p.id) as [string, string, string, string];
      const e = await seed(who);
      const answers = await Promise.all([
        order(who, id, [d, c, b, a]),
        takeOut(who, id, b),
        takeOut(who, id, c),
        add(who, id, [e.id], 1),
      ]);
      expect([200, 409]).toContain(answers[0].status);
      expect(answers.slice(1).map((r) => r.status)).toEqual([200, 200, 200]);
      const doc = await read(who, id);
      expect(doc.pages!.map((p) => p.number)).toEqual([1, 2, 3]);
      expect(pageIds(doc).sort()).toEqual([a, d, e.id].sort());
    }
  });

  it('is the owner’s alone', async () => {
    const family = newFamily();
    const who = await family.person();
    const { id, pages } = await joined(who, [{}, {}]);
    const hidden = await joined(who, [{}, {}], { visibility: 'private' });
    for (const role of ['member', 'admin', 'viewer'] as const) {
      const other = await family.person(role);
      const own = await seed(other);
      const tries = (doc: typeof hidden) => [
        add(other, doc.id, [own.id]),
        order(
          other,
          doc.id,
          doc.pages.map((p) => p.id),
        ),
        takeOut(other, doc.id, doc.pages[0]!.id),
        split(other, doc.id),
      ];
      for (const asked of tries({ id, pages })) {
        const { body } = await asked.expect(403);
        if (role !== 'viewer') expect(body).toEqual({ code: 'FORBIDDEN', params: { id } });
      }
      const unseen = role === 'viewer' ? 403 : 404;
      for (const asked of tries(hidden)) await asked.expect(unseen);
    }
    expect(pageIds(await read(who, id))).toEqual(pages.map((p) => p.id));
    await setRow(who, id, { deletedAt: new Date(), deletedBy: who.ctx.userId });
    await split(who, id).expect(404);
  });
});
