import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { withCopy } from '../assets/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type DocumentBody, type Person, documentKit, startDocumentsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, document, person, pageText } = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const list = async (who: Person, query = '') =>
  (await who.get(`/documents${query}`).expect(200)).body as {
    items: DocumentBody[];
    nextCursor: string | null;
  };
const titles = async (who: Person, query = '') =>
  (await list(who, query)).items.map((d) => d.title);
const tags = async (who: Person) =>
  (
    (await who.get('/documents/tags').expect(200)).body as {
      tags: { name: string; count: number }[];
    }
  ).tags;
const rows = <T>(
  who: Person,
  fn: (trx: Parameters<Parameters<FamilyDb['run']>[1]>[0]) => Promise<T>,
) => app.get(FamilyDb).run(who.ctx, fn);
const day = (n: number) => `2024-05-${String(n).padStart(2, '0')}T10:00:00.000Z`;
const notFound = { code: 'DOCUMENT_NOT_FOUND', params: {} };

describe('GET /documents', () => {
  it('lists own and family documents, newest first, never photos or others’ private ones', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    await document(a, { title: 'Old', createdAt: day(1) });
    await document(a, { title: 'Mine', visibility: 'private', createdAt: day(2) });
    await document(b, { title: 'Theirs', createdAt: day(3) });
    await document(b, { title: 'Secret', visibility: 'private', createdAt: day(4) });
    await seed(a, { name: 'photo.jpg' });
    expect(await titles(a)).toEqual(['Theirs', 'Mine', 'Old']);
    const [theirs, mine] = (await list(a)).items;
    expect(theirs).toMatchObject({ mine: false, visibility: 'family', mime: 'application/pdf' });
    expect(mine).toMatchObject({ mine: true, visibility: 'private', tags: [], people: [] });
  });

  it('pages with a cursor', async () => {
    const f = newFamily();
    const a = await f.person();
    for (let n = 1; n <= 5; n++) await document(a, { title: `D${n}`, createdAt: day(n) });
    const first = await list(a, '?limit=2');
    expect(first.items.map((d) => d.title)).toEqual(['D5', 'D4']);
    const second = await list(a, `?limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map((d) => d.title)).toEqual(['D3', 'D2']);
    const third = await list(a, `?limit=2&cursor=${second.nextCursor}`);
    expect(third).toEqual({ items: [expect.objectContaining({ title: 'D1' })], nextCursor: null });
    await a.get('/documents?cursor=nonsense').expect(400);
  });

  it('filters by tag, person and text, case-insensitively', async () => {
    const f = newFamily();
    const a = await f.person();
    const ivan = await person(a, 'Иван Петров');
    const p1 = await document(a, { title: 'Паспорт Ивана' });
    const p2 = await document(a, { title: 'Справка' });
    await document(a, { title: 'Letter' });
    await a
      .patch(`/documents/${p1.id}`, { tagNames: ['Паспорт'], personIds: [ivan.id] })
      .expect(200);
    await a.patch(`/documents/${p2.id}`, { tagNames: ['медицина'] }).expect(200);
    expect(await titles(a, `?tag=${encodeURIComponent('паспорт')}`)).toEqual(['Паспорт Ивана']);
    expect(await titles(a, `?person=${ivan.id}`)).toEqual(['Паспорт Ивана']);
    expect(await titles(a, `?q=${encodeURIComponent('ПАСПОРТ')}`)).toEqual(['Паспорт Ивана']);
    expect(await titles(a, `?q=${encodeURIComponent('медиц')}`)).toEqual(['Справка']);
    expect(await titles(a, `?q=${encodeURIComponent('петров')}`)).toEqual(['Паспорт Ивана']);
    // `%` is no wildcard: it only separates words, and a query with no words lists everything.
    expect(await titles(a, '?q=%25')).toEqual(await titles(a));
    expect(await titles(a, `?q=${encodeURIComponent('пас%ххх')}`)).toEqual([]);
    await a.get('/documents?person=nope').expect(400);
  });

  it('never shows a private document’s tag to anyone else (Review Focus 1)', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const secret = await document(a, { title: 'Visit', visibility: 'private' });
    await a.patch(`/documents/${secret.id}`, { tagNames: ['онколог'] }).expect(200);
    expect(await tags(a)).toEqual([{ name: 'онколог', count: 1 }]);
    expect(await tags(b)).toEqual([]);
    expect(await titles(b, `?tag=${encodeURIComponent('онколог')}`)).toEqual([]);
    expect(await titles(b, `?q=${encodeURIComponent('онколог')}`)).toEqual([]);
  });

  it('gives back the spelling the caller typed, never a hidden tag’s (Review Focus 1)', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const secret = await document(a, { title: 'Visit', visibility: 'private' });
    await a.patch(`/documents/${secret.id}`, { tagNames: ['онколог'] }).expect(200);
    const own = await document(b, { title: 'Probe' });
    const patched = (await b.patch(`/documents/${own.id}`, { tagNames: ['ОНКОЛОГ'] }).expect(200))
      .body as DocumentBody;
    expect(patched.tags).toEqual(['ОНКОЛОГ']);
    expect((await list(b)).items[0]!.tags).toEqual(['ОНКОЛОГ']);
    expect(await tags(b)).toEqual([{ name: 'ОНКОЛОГ', count: 1 }]);
    // A still sees their own spelling.
    expect((await a.get(`/documents/${secret.id}`).expect(200)).body).toMatchObject({
      tags: ['онколог'],
    });
  });

  it('forgets a case typo once it is off every document', async () => {
    const f = newFamily();
    const a = await f.person();
    const d = await document(a);
    await a.patch(`/documents/${d.id}`, { tagNames: ['пАСПОРТ'] }).expect(200);
    await a.patch(`/documents/${d.id}`, { tagNames: [] }).expect(200);
    const again = (await a.patch(`/documents/${d.id}`, { tagNames: ['Паспорт'] }).expect(200))
      .body as DocumentBody;
    expect(again.tags).toEqual(['Паспорт']);
    expect(await tags(a)).toEqual([{ name: 'Паспорт', count: 1 }]);
  });

  it('keeps one tag for names only the database folds together', async () => {
    const f = newFamily();
    const a = await f.person();
    const d = await document(a);
    // JS lowercases 'İ' to 'i̇', Postgres to 'i': the request dedup lets both through.
    const res = await a.patch(`/documents/${d.id}`, { tagNames: ['İstanbul', 'istanbul'] });
    expect(res.status).toBe(200);
    expect((res.body as DocumentBody).tags).toEqual(['İstanbul']);
    expect(await tags(a)).toEqual([{ name: 'İstanbul', count: 1 }]);
  });
});

describe('GET /documents/:id', () => {
  it('answers the document with what the caller may do', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const viewer = await f.person('viewer');
    const doc = await document(a, { title: 'Birth certificate' });
    const own = (await a.get(`/documents/${doc.id}`).expect(200)).body as DocumentBody;
    expect(own).toMatchObject({
      title: 'Birth certificate',
      canEdit: true,
      canChangeVisibility: true,
      canDelete: true,
      canMoveToPhotos: false,
      mine: true,
    });
    expect((await b.get(`/documents/${doc.id}`).expect(200)).body).toMatchObject({
      canEdit: true,
      canChangeVisibility: false,
      canDelete: false,
      mine: false,
    });
    expect((await viewer.get(`/documents/${doc.id}`).expect(200)).body).toMatchObject({
      canEdit: false,
    });
  });

  it('tells how an image is turned, and nothing of the kind for a PDF', async () => {
    const a = await newFamily().person();
    const pdf = await document(a, { title: 'Contract' });
    expect((await a.get(`/documents/${pdf.id}`).expect(200)).body.edits).toBeNull();
    const image = await document(a, { title: 'Passport', mime: 'image/jpeg' });
    const edits = { turn: 0, wanted: null, failed: false, pictureVersion: 0 };
    expect((await a.get(`/documents/${image.id}`).expect(200)).body.edits).toMatchObject(edits);
    await withCopy(app, a.ctx, image.id, 270);
    expect((await a.get(`/documents/${image.id}`).expect(200)).body.edits).toMatchObject({
      ...{ turn: 270, wanted: null, pictureVersion: 1 },
    });
    const versions = (await list(a)).items.map((d) => [d.title, d.pictureVersion]);
    expect(versions).toEqual([
      ['Passport', 1],
      ['Contract', 0],
    ]);
  });

  it('tells the text state', async () => {
    const a = await newFamily().person();
    const doc = await document(a);
    const text = async () =>
      ((await a.get(`/documents/${doc.id}`).expect(200)).body as { text: unknown }).text;
    const setBlob = (values: Record<string, unknown>) =>
      rows(a, (trx) => trx.updateTable('blob').set(values).where('id', '=', doc.blobId).execute());
    expect(await text()).toEqual({ status: null, pagesRead: null, pagesWithText: null });
    await setBlob({ textStatus: 'pending' });
    expect(await text()).toEqual({ status: 'pending', pagesRead: null, pagesWithText: null });
    await setBlob({ textStatus: null });
    await pageText(a, doc.blobId, ['a', '  \n ', 'b']);
    expect(await text()).toEqual({ status: 'ready', pagesRead: 3, pagesWithText: 2 });
    await setBlob({ textStatus: 'failed', textError: 'TEXT_FAILED' });
    expect(await text()).toEqual({ status: 'failed', pagesRead: null, pagesWithText: null });
  });

  it('is DOCUMENT_NOT_FOUND for what the caller cannot see or that is no document', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const stranger = await newFamily().person();
    const secret = await document(a, { visibility: 'private' });
    const photo = await seed(a);
    expect((await b.get(`/documents/${secret.id}`).expect(404)).body).toEqual(notFound);
    expect((await a.get(`/documents/${photo.id}`).expect(404)).body).toEqual(notFound);
    expect((await stranger.get(`/documents/${photo.id}`).expect(404)).body).toEqual(notFound);
    expect((await a.get('/documents/not-a-uuid').expect(404)).body).toEqual(notFound);
  });
});

describe('PATCH /documents/:id', () => {
  it('a member describes a family document, with audit and a bumped updated_at', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const ivan = await person(b, 'Ivan');
    const doc = await document(a, { title: 'scan_001' });
    const before = await rows(a, (trx) =>
      trx
        .selectFrom('asset')
        .select('updatedAt')
        .where('id', '=', doc.id)
        .executeTakeFirstOrThrow(),
    );
    const res = await b
      .patch(`/documents/${doc.id}`, {
        title: '  Свидетельство о рождении  ',
        date: '1952-03-08',
        tagNames: ['свидетельство', 'Архив', 'СВИДЕТЕЛЬСТВО'],
        personIds: [ivan.id],
      })
      .expect(200);
    expect(res.body).toMatchObject({
      title: 'Свидетельство о рождении',
      date: '1952-03-08',
      tags: ['Архив', 'свидетельство'],
      people: [{ id: ivan.id, name: 'Ivan' }],
    });
    const after = await rows(a, (trx) =>
      trx
        .selectFrom('asset')
        .select('updatedAt')
        .where('id', '=', doc.id)
        .executeTakeFirstOrThrow(),
    );
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const audit = await rows(a, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'params'])
        .where('targetId', '=', doc.id)
        .where('action', '=', 'document.update')
        .execute(),
    );
    expect(audit).toEqual([
      { actorId: b.ctx.userId, params: { fields: ['title', 'date', 'tagNames', 'personIds'] } },
    ]);

    // Replacing the sets drops what is left out; date null clears it.
    const cleared = await a
      .patch(`/documents/${doc.id}`, { date: null, tagNames: ['Архив'], personIds: [] })
      .expect(200);
    expect(cleared.body).toMatchObject({ date: null, tags: ['Архив'], people: [] });
  });

  it('only the owner edits a private document; a viewer edits nothing', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const viewer = await f.person('viewer');
    const secret = await document(a, { visibility: 'private' });
    const shared = await document(a);
    expect((await b.patch(`/documents/${secret.id}`, { title: 'x' }).expect(404)).body).toEqual(
      notFound,
    );
    await a.patch(`/documents/${secret.id}`, { title: 'Mine' }).expect(200);
    const refused = await viewer.patch(`/documents/${shared.id}`, { title: 'x' }).expect(403);
    expect(refused.body).toEqual({ code: 'FORBIDDEN', params: { id: shared.id } });
  });

  it('validates the input', async () => {
    const f = newFamily();
    const a = await f.person();
    const doc = await document(a);
    const field = async (body: object) =>
      (
        (await a.patch(`/documents/${doc.id}`, body).expect(400)).body as {
          params: { field: string };
        }
      ).params.field;
    expect(await field({})).toBe('body');
    expect(await field({ title: '   ' })).toBe('title');
    expect(await field({ title: 'x'.repeat(301) })).toBe('title');
    expect(await field({ date: '1952-02-30' })).toBe('date');
    expect(await field({ date: '0999-01-01' })).toBe('date');
    expect(await field({ date: '3000-01-01' })).toBe('date');
    expect(await field({ tagNames: Array.from({ length: 21 }, (_, i) => `t${i}`) })).toBe(
      'tagNames',
    );
    expect(await field({ tagNames: ['x'.repeat(101)] })).toBe('tagNames');
    expect(await field({ personIds: ['nope'] })).toBe('personIds');
    const ghost = '01900000-0000-7000-8000-000000000000';
    expect(
      (await a.patch(`/documents/${doc.id}`, { personIds: [ghost] }).expect(404)).body,
    ).toEqual({ code: 'PERSON_NOT_FOUND', params: { id: ghost } });
  });

  it('keeps one tag when two members add it at once in different cases (Review Focus 5)', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const d1 = await document(a);
    const d2 = await document(b);
    const [r1, r2] = await Promise.all([
      a.patch(`/documents/${d1.id}`, { tagNames: ['Паспорт'] }),
      b.patch(`/documents/${d2.id}`, { tagNames: ['паспорт'] }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const all = await rows(a, (trx) => trx.selectFrom('tag').select('name').execute());
    expect(all).toHaveLength(1);
    expect(await tags(a)).toEqual([{ name: expect.stringMatching(/^[Пп]аспорт$/), count: 2 }]);
    expect((await a.get(`/documents/${d1.id}`).expect(200)).body).toMatchObject({
      tags: ['Паспорт'],
    });
  });
});

describe('POST /documents/tags/rename', () => {
  const rename = (who: Person, from: string, to: string) =>
    who.post('/documents/tags/rename', { from, to });
  const tagged = async (who: Person, names: string[], visibility?: 'private' | 'family') => {
    const d = await document(who, visibility ? { visibility } : {});
    await who.patch(`/documents/${d.id}`, { tagNames: names }).expect(200);
    return d;
  };
  const tagsOf = async (who: Person, id: string) =>
    ((await who.get(`/documents/${id}`).expect(200)).body as DocumentBody).tags;
  const tagNotFound = { code: 'TAG_NOT_FOUND', params: {} };

  it('renames a tag on every document the caller sees', async () => {
    const a = await newFamily().person();
    await tagged(a, ['паспорт']);
    await tagged(a, ['паспорт']);
    expect((await rename(a, 'паспорт', 'Паспорт РФ').expect(200)).body).toEqual({
      name: 'Паспорт РФ',
      count: 2,
    });
    expect(await tags(a)).toEqual([{ name: 'Паспорт РФ', count: 2 }]);
  });

  it('a case-only rename changes the spelling', async () => {
    const a = await newFamily().person();
    const d = await tagged(a, ['пАСПОРТ']);
    expect((await rename(a, 'паспорт', 'Паспорт').expect(200)).body).toEqual({
      name: 'Паспорт',
      count: 1,
    });
    expect(await tagsOf(a, d.id)).toEqual(['Паспорт']);
  });

  it('merges into an existing tag, one link per document', async () => {
    const a = await newFamily().person();
    const d1 = await tagged(a, ['Паспорт', 'паспорта']);
    await tagged(a, ['паспорта']);
    expect((await rename(a, 'паспорта', 'Паспорт').expect(200)).body).toEqual({
      name: 'Паспорт',
      count: 2,
    });
    expect(await tags(a)).toEqual([{ name: 'Паспорт', count: 2 }]);
    expect(await tagsOf(a, d1.id)).toEqual(['Паспорт']);
  });

  it('leaves another member’s private document alone', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const secret = await tagged(b, ['паспорт'], 'private');
    await tagged(a, ['Паспорт']);
    expect((await rename(a, 'паспорт', 'Документ').expect(200)).body).toEqual({
      name: 'Документ',
      count: 1,
    });
    expect(await tagsOf(b, secret.id)).toEqual(['паспорт']);
    expect(await tags(b)).toEqual(
      expect.arrayContaining([
        { name: 'паспорт', count: 1 },
        { name: 'Документ', count: 1 },
      ]),
    );
  });

  it('a tag only on someone else’s private document is not found', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const secret = await tagged(b, ['секрет'], 'private');
    expect((await rename(a, 'секрет', 'x').expect(404)).body).toEqual(tagNotFound);
    expect(await tagsOf(b, secret.id)).toEqual(['секрет']);
  });

  it('renaming into a name only a private document uses is a plain rename', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const secret = await tagged(b, ['Архив'], 'private');
    const own = await tagged(a, ['архив-1']);
    expect((await rename(a, 'архив-1', 'архив').expect(200)).body).toEqual({
      name: 'архив',
      count: 1,
    });
    expect(await tagsOf(b, secret.id)).toEqual(['Архив']);
    expect(await tagsOf(a, own.id)).toEqual(['архив']);
  });

  it('a viewer may not rename', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    await tagged(a, ['паспорт']);
    expect((await rename(viewer, 'паспорт', 'x').expect(403)).body).toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('another family’s tag is not found', async () => {
    const a = await newFamily().person();
    const other = await newFamily().person();
    await tagged(other, ['чужой']);
    expect((await rename(a, 'чужой', 'x').expect(404)).body).toEqual(tagNotFound);
  });

  it('validates names', async () => {
    const a = await newFamily().person();
    expect((await rename(a, '', 'x').expect(400)).body).toMatchObject({
      params: { field: 'from' },
    });
    expect((await rename(a, 'x', 'y'.repeat(101)).expect(400)).body).toMatchObject({
      params: { field: 'to' },
    });
  });

  it('a rename that waits on a document’s edit sees the edit', async () => {
    const a = await newFamily().person();
    const d1 = await tagged(a, ['A']);
    await tagged(a, ['A']);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const locked = new Promise<void>((resolve) => (held = resolve));
    // An edit of d1 as PATCH does it: lock the document, then take the tag off.
    const edit = app.get(FamilyDb).run(a.ctx, async (trx) => {
      await trx.selectFrom('asset').select('id').where('id', '=', d1.id).forUpdate().execute();
      await trx.deleteFrom('assetTag').where('assetId', '=', d1.id).execute();
      held();
      await gate;
    });
    await locked;
    const renaming = rename(a, 'A', 'B').then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await edit;
    const res = await renaming;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: 'B', count: 1 });
    expect(await tagsOf(a, d1.id)).toEqual([]);
  });

  it('bumps the documents and audits once', async () => {
    const a = await newFamily().person();
    const d = await tagged(a, ['паспорт']);
    const updated = () =>
      rows(a, (trx) =>
        trx
          .selectFrom('asset')
          .select('updatedAt')
          .where('id', '=', d.id)
          .executeTakeFirstOrThrow(),
      );
    const before = await updated();
    await rename(a, 'паспорт', 'Паспорт').expect(200);
    expect((await updated()).updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const audit = await rows(a, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'targetType', 'params'])
        .where('action', '=', 'tag.rename')
        .execute(),
    );
    expect(audit).toEqual([
      {
        actorId: a.ctx.userId,
        targetType: 'tag',
        params: { from: 'паспорт', to: 'Паспорт', count: 1 },
      },
    ]);
  });
});
