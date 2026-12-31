import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type EditsJob, copyMade, jobsOf } from '../assets/pages.testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type DocumentBody, type Person, documentKit, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = documentKit(() => ({ app, db, auth }));
const { newFamily, seed, joined, seedTags, seedPerson, inFamily } = kit;

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const join = (who: Person, assetIds: unknown) => who.post('/documents/join', { assetIds });
const joinAll = async (who: Person, assetIds: string[]) =>
  (await join(who, assetIds).expect(201)).body as DocumentBody;
const read = async (who: Person, id: string) =>
  (await who.get(`/documents/${id}`).expect(200)).body as DocumentBody;
const row = (who: Person, id: string) =>
  inFamily(who, (trx) =>
    trx.selectFrom('asset').selectAll().where('id', '=', id).executeTakeFirst(),
  );
const ids = (doc: DocumentBody) => doc.pages!.map((p) => p.id);
const at = (takenAtLocal: string) => ({ takenAtLocal, takenAtOffset: 0 });

describe('POST /documents/join', () => {
  it('orders the pages by when they were taken, then by name', async () => {
    const who = await newFamily().person();
    const last = await seed(who, { name: 'a.jpg' });
    const third = await seed(who, { ...at('2026-05-01T10:00:05'), name: 'c.jpg' });
    const first = await seed(who, { ...at('2026-05-01T10:00:00'), name: 'z.jpg' });
    const second = await seed(who, { ...at('2026-05-01T10:00:05'), name: 'b.jpg' });
    const doc = await joinAll(who, [last.id, third.id, first.id, second.id]);
    expect(ids(doc)).toEqual([first.id, second.id, third.id, last.id]);
    expect(doc.pages!.map((p) => p.number)).toEqual([1, 2, 3, 4]);
    expect(doc.pages![0]).toEqual({
      ...{ id: first.id, number: 1, originalName: 'z.jpg', size: 10, pictureVersion: 0 },
      edits: {
        ...{ turn: 0, wanted: null, failed: false, pictureVersion: 0 },
        ...{ width: null, height: null },
      },
    });
    expect(doc.title).toBe('z');
  });

  it('makes one document with what was known of all', async () => {
    const who = await newFamily().person();
    const [anna, boris] = [await seedPerson(who, 'Anna'), await seedPerson(who, 'Boris')];
    const photo = await seed(who, { ...at('2026-05-01T10:00:00'), name: 'IMG_1.jpg' });
    const paper = await seed(who, {
      ...{ kind: 'document', title: 'Passport', mime: 'image/png' },
      ...at('2026-04-01T10:00:00'),
    });
    await seedTags(who, photo.id, ['id', 'travel']);
    await seedTags(who, paper.id, ['ID']);
    await who
      .patch(`/documents/${paper.id}`, { date: '2020-02-03', personIds: [anna, boris] })
      .expect(200);

    const doc = await joinAll(who, [photo.id, paper.id]);
    expect(doc).toMatchObject({
      ...{ title: 'Passport', date: '2020-02-03', mine: true, status: 'ready' },
      people: [{ name: 'Anna' }, { name: 'Boris' }],
      ...{ canEdit: true, canArrange: true, canDelete: true, canChangeVisibility: true },
      ...{ mime: 'application/pdf', pageCount: 2, pdf: 'making', edits: null, size: 20 },
      ...{ canMoveToPhotos: false },
    });
    expect(doc.tags.map((t) => t.toLowerCase())).toEqual(['id', 'travel']);
    expect(doc.tags).toContain('ID');
    expect(ids(doc)).toEqual([paper.id, photo.id]);

    const { body } = await who.get('/documents').expect(200);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      ...{ id: doc.id, mime: 'application/pdf', pageCount: 2, pdf: 'making' },
    });
    expect((await who.get('/timeline').expect(200)).body.items).toEqual([]);
    expect(await jobsOf(db, doc.id)).toHaveLength(1);
    const audits = await inFamily(who, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['action', 'params'])
        .where('targetId', '=', doc.id)
        .execute(),
    );
    expect(audits).toEqual([{ action: 'document.join', params: { pages: 2 } }]);
    for (const page of [photo, paper]) {
      const { textStatus } = await inFamily(who, (trx) =>
        trx
          .selectFrom('blob')
          .select('textStatus')
          .where('id', '=', page.blobId)
          .executeTakeFirstOrThrow(),
      );
      expect(textStatus).toBe('pending');
    }
  });

  it('takes no more tags and people than a document may have', async () => {
    const who = await newFamily().person();
    const [a, b] = [await seed(who, at('2026-05-01T10:00:00')), await seed(who)];
    const names = (letter: string) => Array.from({ length: 15 }, (_, n) => `${letter}${n + 10}`);
    await seedTags(who, a.id, names('b'));
    await seedTags(who, b.id, names('a'));
    const { tags } = await joinAll(who, [a.id, b.id]);
    expect(tags).toHaveLength(20);
    expect(tags).toEqual(expect.arrayContaining(names('b')));
  });

  it('is private when one of them is', async () => {
    const who = await newFamily().person();
    const family = () => seed(who, { visibility: 'family' });
    const hidden = () => seed(who, { visibility: 'private' });
    const [shown, mixed, own] = [
      await joinAll(who, [(await family()).id, (await family()).id]),
      await joinAll(who, [(await family()).id, (await hidden()).id]),
      await joinAll(who, [(await hidden()).id, (await hidden()).id]),
    ];
    expect([shown, mixed, own].map((d) => d.visibility)).toEqual(['family', 'private', 'private']);
    const pages = await Promise.all(ids(mixed).map((id) => row(who, id)));
    expect(pages.map((p) => p!.visibility)).toEqual(['private', 'private']);
    expect(pages.map((p) => (p!.pageBefore as { visibility: string }).visibility).sort()).toEqual([
      'family',
      'private',
    ]);
  });

  it('refuses what cannot be a page, and changes nothing', async () => {
    const family = newFamily();
    const [who, other, stranger] = [
      ...[await family.person(), await family.person()],
      await newFamily().person(),
    ];
    const photo = await seed(who);
    const refused = async (id: string, status: number, code: string) => {
      const { body } = await join(who, [photo.id, id]).expect(status);
      expect(body, code).toEqual({ code, params: { id } });
      expect((await row(who, photo.id))!.kind).toBe('photo');
    };
    await refused((await seed(who, { kind: 'video' })).id, 409, 'PAGE_NOT_SUPPORTED');
    await refused((await kit.document(who)).id, 409, 'PAGE_NOT_SUPPORTED');
    await refused((await seed(who, { failed: true })).id, 409, 'PAGE_NOT_SUPPORTED');
    const doc = await joined(who, [{}, {}]);
    await refused(doc.id, 409, 'PAGE_NOT_SUPPORTED');
    await refused(doc.pages[0]!.id, 409, 'PAGE_NOT_SUPPORTED');
    const waiting = await seed(who);
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ status: 'processing' }).where('id', '=', waiting.id).execute(),
    );
    await refused(waiting.id, 409, 'PAGE_NOT_READY');
    await refused((await seed(other)).id, 403, 'FORBIDDEN');
    await refused((await seed(other, { visibility: 'private' })).id, 404, 'NOT_FOUND');
    await refused((await seed(who, { deleted: true })).id, 404, 'NOT_FOUND');
    await refused((await seed(stranger)).id, 404, 'NOT_FOUND');
    await refused(randomUUID(), 404, 'NOT_FOUND');

    const invalid = { code: 'INVALID_REQUEST', params: { field: 'assetIds' } };
    for (const bad of [[photo.id], [photo.id, photo.id], [], 'x', [photo.id, 'x'], undefined]) {
      expect((await join(who, bad).expect(400)).body).toEqual(invalid);
    }
    const many = Array.from({ length: 101 }, () => randomUUID());
    expect((await join(who, many).expect(409)).body).toEqual({
      ...{ code: 'TOO_MANY_PAGES', params: { max: 100 } },
    });
    const viewer = await family.person('viewer');
    await join(viewer, [photo.id, randomUUID()]).expect(403);
  });

  it('keeps a turn asked for before', async () => {
    const who = await newFamily().person();
    const [a, b] = [await seed(who, at('2026-05-01T10:00:00')), await seed(who)];
    await who.put(`/assets/${a.id}/edits`, { turn: 90 }).expect(200);
    const doc = await joinAll(who, [a.id, b.id]);
    expect(doc.pages![0]!.edits).toMatchObject({ turn: 0, wanted: 90 });
    const job: EditsJob = await copyMade(app, db, who.ctx, a.id);
    const after = await read(who, doc.id);
    expect(after.pages![0]).toMatchObject({ pictureVersion: 1, edits: { turn: 90, wanted: null } });
    expect((await jobsOf(db, doc.id)).map((j) => j.version)).toEqual([1, 2]);
    // Until there is a PDF the document shows its first page.
    expect((await row(who, doc.id))!.blobId).toBe(job.blobId);
  });
});

describe('a document made of pages', () => {
  it('does not become a photo, though it shows one until it has its PDF', async () => {
    const who = await newFamily().person();
    const { id } = await joined(who, [{}, {}]);
    const { body } = await who.post('/assets/kind', { ids: [id], kind: 'photo' }).expect(409);
    expect(body).toEqual({ code: 'KIND_NOT_CONVERTIBLE', params: { id } });
  });

  it('answers when it is asked for by one of its pages', async () => {
    const family = newFamily();
    const [who, other] = [await family.person(), await family.person()];
    const { id, pages } = await joined(who, [{}, {}], { visibility: 'private' });
    const page = pages[1]!.id;
    expect(await read(who, page)).toMatchObject({ id });
    const { body } = await who.patch(`/documents/${page}`, { title: 'New' }).expect(200);
    expect(body).toMatchObject({ id, title: 'New' });
    await other.get(`/documents/${page}`).expect(404);
    await other.patch(`/documents/${page}`, { title: 'x' }).expect(404);
  });

  it('is seen by the family, and arranged by its owner', async () => {
    const family = newFamily();
    const who = await family.person();
    const { id } = await joined(who, [{}, {}]);
    expect((await read(who, id)).canArrange).toBe(true);
    for (const [role, canEdit] of [
      ['admin', true],
      ['member', true],
      ['viewer', false],
    ] as const) {
      const doc = await read(await family.person(role), id);
      expect(doc, role).toMatchObject({ canArrange: false, canEdit });
      expect(doc.pages).toHaveLength(2);
    }
  });

  it('is told apart from documents of one file', async () => {
    const who = await newFamily().person();
    const pdf = await read(who, (await kit.document(who)).id);
    expect(pdf).toMatchObject({ pdf: null, pages: null, canArrange: false });
    const picture = await read(who, (await kit.document(who, { mime: 'image/jpeg' })).id);
    expect(picture).toMatchObject({ pdf: null, pages: null, canArrange: true });
  });

  it('says how large its PDF is once there is one', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, [{ size: 100 }, { size: 11 }]);
    expect(await read(who, id)).toMatchObject({ size: 111, pdf: 'making' });
    const made = await seed(who, { mime: 'application/pdf', size: 500 });
    const show = (change: object) =>
      inFamily(who, (trx) => trx.updateTable('asset').set(change).where('id', '=', id).execute());
    await show({ blobId: made.blobId, pdfVersion: 1 });
    expect(await read(who, id)).toMatchObject({ size: 500, pdf: 'ready' });
    await inFamily(who, (trx) =>
      sql`update asset set edits_wanted = '{"turn": 90}' where id = ${pages[0]!.id}`.execute(trx),
    );
    expect(await read(who, id)).toMatchObject({ pdf: 'making' });
  });
});

describe('POST /documents/:id/pdf', () => {
  it('asks again for a PDF that could not be made', async () => {
    const family = newFamily();
    const [who, viewer] = [await family.person(), await family.person('viewer')];
    const { id } = await joined(who, [{}, {}]);
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ pdfError: 'PDF_FAILED' }).where('id', '=', id).execute(),
    );
    expect(await read(who, id)).toMatchObject({ pdf: 'failed' });
    await viewer.post(`/documents/${id}/pdf`).expect(403);
    const { body } = await who.post(`/documents/${id}/pdf`).expect(200);
    expect(body).toMatchObject({ id, pdf: 'making' });
    expect(await jobsOf(db, id)).toHaveLength(1);
    // One is on its way already.
    await who.post(`/documents/${id}/pdf`).expect(200);
    expect(await jobsOf(db, id)).toHaveLength(1);
    const single = await kit.document(who);
    await who.post(`/documents/${single.id}/pdf`).expect(200);
    expect(await jobsOf(db, single.id)).toHaveLength(0);
    await who.post(`/documents/${randomUUID()}/pdf`).expect(404);
  });
});

describe('GET /documents?joinable=true', () => {
  it('lists the caller’s own pictures alone', async () => {
    const family = newFamily();
    const [who, other] = [await family.person(), await family.person()];
    const image = { mime: 'image/jpeg' };
    const mine = await kit.document(who, { ...image, title: 'Front' });
    await kit.document(who);
    await kit.document(other, image);
    await joined(who, [{}, {}]);
    const waiting = await kit.document(who, image);
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ status: 'processing' }).where('id', '=', waiting.id).execute(),
    );
    const list = async (query: string) =>
      ((await who.get(`/documents?${query}`).expect(200)).body.items as DocumentBody[]).map(
        (d) => d.id,
      );
    expect(await list('joinable=true')).toEqual([mine.id]);
    expect(await list('joinable=true&q=fro')).toEqual([mine.id]);
    expect(await list('joinable=true&q=back')).toEqual([]);
    await who.get('/documents?joinable=1').expect(400);
  });
});
