import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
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

type Page = { items: DocumentBody[]; nextCursor: string | null };
const search = async (who: Person, q: string, cursor?: string) =>
  (
    await who
      .get(
        `/documents?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      )
      .expect(200)
  ).body as Page;
const titles = async (who: Person, q: string) => (await search(who, q)).items.map((d) => d.title);
const day = (n: number) => `2024-05-${String(n).padStart(2, '0')}T10:00:00.000Z`;
/** The highlighted parts of a match, as written in the fragment. */
const marked = (m: NonNullable<DocumentBody['match']>) =>
  m.highlights.map(([a, b]) => m.text.slice(a, b));

describe('GET /documents?q= inside the text', () => {
  it('finds a document by a word on any page, in another form', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan 001' });
    await pageText(a, doc.blobId, ['first', 'second', 'Выданы отделом ОВД района']);
    const contract = await document(a, { title: 'Scan 002' });
    await pageText(a, contract.blobId, ['The contract of sale']);
    const [found] = (await search(a, 'выдан')).items;
    expect(found).toMatchObject({ id: doc.id, match: { page: 3, morePages: 0 } });
    expect(await titles(a, 'contracts')).toEqual(['Scan 002']);
  });

  it('every word must match somewhere: title, tags, people or text', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Паспорт' });
    await pageText(a, doc.blobId, ['Выдан отделом ОВД']);
    const anna = await person(a, 'Анна');
    await a
      .patch(`/documents/${doc.id}`, { tagNames: ['личное'], personIds: [anna.id] })
      .expect(200);
    expect(await titles(a, 'паспорт овд')).toEqual(['Паспорт']);
    expect(await titles(a, 'анна личное выдан')).toEqual(['Паспорт']);
    expect(await titles(a, 'паспорт загс')).toEqual([]);
  });

  it('the last word matches as a prefix; a one-letter word is dropped', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan' });
    await pageText(a, doc.blobId, ['Свидетельство о рождении']);
    await document(a, { title: 'Other' });
    expect(await titles(a, 'рожд')).toEqual(['Scan']);
    expect(await titles(a, 'свидетельство р')).toEqual(['Scan']);
    expect((await titles(a, 'р')).sort()).toEqual(['Other', 'Scan']);
  });

  it('finds dates and numbers written with dots, dashes and slashes', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan 001' });
    await pageText(a, doc.blobId, ['Родился 12.03.1985, паспорт 45-06 123456, дом 15/27']);
    await document(a, { title: 'Other' });
    for (const q of ['12.03.1985', '1985', '45-06', '06', '15/27']) {
      expect(await titles(a, q), q).toEqual(['Scan 001']);
    }
    const match = (await search(a, '12.03.1985')).items[0]!.match!;
    expect(match.text).toContain('Родился 12.03.1985, паспорт 45-06');
    expect(marked(match)).toEqual(['12', '03', '1985']);
  });

  it('a query of stop words only still searches titles, tags and people', async () => {
    const a = await newFamily().person();
    await document(a, { title: 'Will of Ivan' });
    const other = await document(a, { title: 'Scan' });
    await pageText(a, other.blobId, ['It will be done']);
    const [found] = (await search(a, 'will')).items;
    expect(await titles(a, 'will')).toEqual(['Will of Ivan']);
    expect(found?.match).toBeUndefined();
  });

  it('stop words and one-letter words are dropped from the whole query', async () => {
    const a = await newFamily().person();
    const scan = await document(a, { title: 'Scan 001' });
    await pageText(a, scan.blobId, ['Свидетельство о рождении']);
    const passport = await document(a, { title: 'Scan 002' });
    await pageText(a, passport.blobId, ['Passport of the citizen']);
    expect(await titles(a, 'свидетельство о рождении')).toEqual(['Scan 001']);
    expect(await titles(a, 'the passport')).toEqual(['Scan 002']);
    // One-letter words only: no search at all. A stop word alone: titles, tags and people only.
    expect((await titles(a, 'о в')).sort()).toEqual(['Scan 001', 'Scan 002']);
    expect(await titles(a, 'о the в')).toEqual([]);
  });

  it("query syntax characters are words' separators, never operators", async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan' });
    await pageText(a, doc.blobId, ['alpha beta']);
    expect(await titles(a, "&|!:*'")).toEqual(['Scan']);
    expect(await titles(a, 'alpha&beta')).toEqual(['Scan']);
    expect(await titles(a, "alpha:* | !'beta")).toEqual(['Scan']);
    expect(await titles(a, 'alpha<->gamma')).toEqual([]);
  });

  it('metadata matches come first, then text by rank, then newest', async () => {
    const a = await newFamily().person();
    const weak = await document(a, { title: 'Weak', createdAt: day(5) });
    await pageText(a, weak.blobId, ['A long page that says pension once among many other words']);
    const strong = await document(a, { title: 'Strong', createdAt: day(1) });
    await pageText(a, strong.blobId, ['Pension pension pension']);
    await document(a, { title: 'Pension book', createdAt: day(2) });
    const tie1 = await document(a, { title: 'Tie old', createdAt: day(3) });
    const tie2 = await document(a, { title: 'Tie new', createdAt: day(4) });
    await pageText(a, tie1.blobId, ['pension']);
    await pageText(a, tie2.blobId, ['pension']);
    const order = await titles(a, 'pension');
    expect(order[0]).toBe('Pension book');
    expect(order.indexOf('Strong')).toBeLessThan(order.indexOf('Weak'));
    expect(order.indexOf('Tie new')).toBeLessThan(order.indexOf('Tie old'));
  });

  it('match: the best page, how many more, and the highlighted fragment', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan' });
    await pageText(a, doc.blobId, [
      'Nothing here',
      'Паспорт гражданина выдан отделом ОВД района',
      'Ничего',
      'Ещё раз ОВД',
      'Паспорт',
    ]);
    const [found] = (await search(a, 'паспорт овд')).items;
    expect(found!.match).toMatchObject({ page: 2, morePages: 2 });
    expect(found!.match!.text).toContain('гражданина');
    expect(marked(found!.match!)).toEqual(['Паспорт', 'ОВД']);
  });

  it('ё and е are one letter, in the text and in titles', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Scan' });
    await pageText(a, doc.blobId, ['Справка Ёлкина']);
    await document(a, { title: 'Счёт за свет' });
    expect(await titles(a, 'елкина')).toEqual(['Scan']);
    expect(await titles(a, 'ЁЛКИНА')).toEqual(['Scan']);
    expect(await titles(a, 'счет')).toEqual(['Счёт за свет']);
  });

  it('no match field when only metadata matched', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Диплом' });
    await pageText(a, doc.blobId, ['Нечто другое']);
    const [found] = (await search(a, 'диплом')).items;
    expect(found).not.toHaveProperty('match');
  });

  it('pages with q do not repeat or skip', async () => {
    const a = await newFamily().person();
    for (let i = 0; i < 70; i++) {
      const doc = await document(a, { title: `Doc ${i}`, createdAt: day(1 + (i % 20)) });
      await pageText(a, doc.blobId, ['common word']);
    }
    const first = await search(a, 'common');
    expect(first.items).toHaveLength(60);
    const second = await search(a, 'common', first.nextCursor!);
    expect(second.items).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = new Set([...first.items, ...second.items].map((d) => d.id));
    expect(ids.size).toBe(70);
  });

  it('a cursor of the other kind is refused', async () => {
    const a = await newFamily().person();
    for (let i = 0; i < 3; i++) await document(a, { title: `Doc ${i}` });
    const plain = (await a.get('/documents?limit=1').expect(200)).body as Page;
    await a.get(`/documents?q=doc&cursor=${plain.nextCursor}`).expect(400);
    const searched = (await a.get('/documents?q=doc&limit=1').expect(200)).body as Page;
    await a.get(`/documents?cursor=${searched.nextCursor}`).expect(400);
  });
});

describe('GET /documents?q= never shows what the caller may not see', () => {
  it("another family's text is not found", async () => {
    const a = await newFamily().person();
    const stranger = await newFamily().person();
    const doc = await document(stranger, { title: 'Theirs' });
    await pageText(stranger, doc.blobId, ['секретное слово']);
    expect(await titles(a, 'секретное')).toEqual([]);
  });

  it("another member's private document is not found by its words, while the uploader of the same bytes finds their own", async () => {
    const family = newFamily();
    const a = await family.person();
    const b = await family.person();
    const c = await family.person();
    const secret = await document(a, { title: 'Private one', visibility: 'private' });
    await pageText(a, secret.blobId, ['завещание бабушки']);
    await seed(b, {
      kind: 'document',
      title: 'My copy',
      visibility: 'private',
      blobId: secret.blobId,
    });
    expect(await titles(c, 'завещание')).toEqual([]);
    expect(await titles(b, 'завещание')).toEqual(['My copy']);
    expect(await titles(a, 'завещание')).toEqual(['Private one']);
  });

  it('a trashed document is not found', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Gone' });
    await pageText(a, doc.blobId, ['удалённый текст']);
    await a.post('/assets/delete', { ids: [doc.id] }).expect(200);
    expect(await titles(a, 'удаленный')).toEqual([]);
  });

  it('a document moved to photos is not found by its text', async () => {
    const a = await newFamily().person();
    const doc = await document(a, { title: 'Photo now', mime: 'image/jpeg' });
    await pageText(a, doc.blobId, ['квитанция']);
    expect(await titles(a, 'квитанция')).toEqual(['Photo now']);
    await a.post('/assets/kind', { ids: [doc.id], kind: 'photo' }).expect(200);
    expect(await titles(a, 'квитанция')).toEqual([]);
  });
});
