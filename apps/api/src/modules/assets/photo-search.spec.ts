import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { type Person, type Seed, peopleKit } from './people.testing.js';
import { type PersonNames, peopleCalled } from './photo-search.js';
import { startArchiveApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, seedPerson, seedFace, seedTags, inFamily } = peopleKit(() => ({
  app,
  db,
  auth,
}));

const ask = (q: string, more = '') => `?q=${encodeURIComponent(q)}${more}`;
/** What a search finds, newest first. */
async function found(who: Person, q: string, more = ''): Promise<string[]> {
  const res = await who.get(`/timeline${ask(q, more)}`).expect(200);
  return res.body.items.map((item: { id: string }) => item.id);
}
const at = (day: number): Seed => ({
  takenAtLocal: `2024-03-${String(day).padStart(2, '0')}T10:00:00`,
});

const setDescription = (who: Person, id: string, description: string) =>
  inFamily(who, (trx) =>
    trx.updateTable('asset').set({ description }).where('id', '=', id).execute(),
  );
const described = async (who: Person, description: string, o: Seed = {}) => {
  const { id } = await seed(who, o);
  await setDescription(who, id, description);
  return id;
};
const tagged = async (who: Person, tag: string, o: Seed = {}) => {
  const { id } = await seed(who, o);
  await seedTags(who, id, [tag]);
  return id;
};
const album = (
  who: Person,
  title: string,
  assetIds: string[],
  o: { visibility?: 'private' | 'family'; hidden?: boolean } = {},
) =>
  inFamily(who, async (trx) => {
    const { id } = await trx
      .insertInto('album')
      .values({
        familyId: who.ctx.familyId,
        authorId: who.ctx.userId,
        title,
        visibility: o.visibility ?? 'family',
        ...(o.hidden && { hiddenWithMemberAt: new Date() }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('albumAsset')
      .values(assetIds.map((assetId) => ({ familyId: who.ctx.familyId, albumId: id, assetId })))
      .execute();
    return id;
  });

describe('peopleCalled', () => {
  const names = (name: string, parts: Partial<PersonNames> = {}): PersonNames => ({
    ...{ id: name, name, surname: null, firstName: null, middleName: null, birthSurname: null },
    ...parts,
  });
  const family = [
    names('Виктор'),
    names('Виктория'),
    names('Иван'),
    names('Пётр', { surname: 'Иванов' }),
    names('Анна-Мария'),
    names('Валентина', { birthSurname: 'Ким', middleName: 'Олеговна' }),
    names('Баба Валя', { firstName: 'Валерия'.normalize('NFD') }),
  ];

  it.each([
    ['виктор', ['Виктор']],
    ['вик', ['Виктор', 'Виктория']],
    ['иван', ['Иван']],
    ['иванов', ['Пётр']],
    ['петр', ['Пётр']],
    ['мария', ['Анна-Мария']],
    ['ким', ['Валентина']],
    ['олег', ['Валентина']],
    ['валерия', ['Баба Валя']],
    ['вал', ['Валентина', 'Баба Валя']],
    ['вали', []],
    ['ктор', []],
  ])('%s', (word, called) => {
    expect(peopleCalled(word, family)).toEqual(called);
  });
});

describe('photo search', () => {
  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
  }, 60_000);
  afterAll(async () => {
    await app.close();
  });

  it('looks through descriptions, tags, people and albums, for photos and videos', async () => {
    const me = await newFamily().person();
    const text = await described(me, 'Чиним лодку на Волге', at(9));
    const tag = await tagged(me, 'Лодка', { ...at(8), kind: 'video' });
    const { id: face } = await seed(me, at(7));
    await seedFace(me, face, await seedPerson(me, 'Капитан Лодкин'));
    const { id: inAlbum } = await seed(me, { ...at(6), kind: 'video' });
    await album(me, 'Лодки', [inAlbum]);
    await seed(me, at(5));
    expect(await found(me, 'лодка')).toEqual([text, tag, inAlbum]);
    expect(await found(me, 'лодк')).toEqual([text, tag, face, inAlbum]);
    expect(await found(me, 'капитан')).toEqual([face]);
  });

  it('needs every word, each of them anywhere', async () => {
    const me = await newFamily().person();
    const grandma = await seedPerson(me, 'Бабушка');
    const { id: both } = await seed(me, at(3));
    const { id: alone } = await seed(me, at(2));
    const { id: dacha } = await seed(me, at(1));
    await seedFace(me, both, grandma);
    await seedFace(me, alone, grandma);
    await album(me, 'Дача', [both, dacha]);
    expect(await found(me, 'бабушка дача')).toEqual([both]);
    expect(await found(me, 'ДАЧА, бабушка!')).toEqual([both]);
    expect(await found(me, 'бабушка')).toEqual([both, alone]);
    expect(await found(me, 'бабушка дача море')).toEqual([]);
  });

  it('finds a word in its other forms and by its beginning, in any case, ё as е', async () => {
    const me = await newFamily().person();
    const { id: dacha } = await seed(me, at(9));
    await album(me, 'Дача', [dacha]);
    const bike = await tagged(me, 'велосипед', at(8));
    const photos = await described(me, 'Old photos', at(7));
    const tree = await tagged(me, 'Ёлка', at(6));
    const fir = await described(me, 'у елки', at(5));
    const date = await described(me, 'снято 12.03.1985, IMG_77', at(4));
    for (const q of ['дачи', 'ДАЧУ', 'дач']) expect(await found(me, q)).toEqual([dacha]);
    expect(await found(me, 'велос')).toEqual([bike]);
    expect(await found(me, 'photo')).toEqual([photos]);
    for (const q of ['елка', 'ёлка']) expect(await found(me, q)).toEqual([tree, fir]);
    for (const q of ['1985', '12.03.1985', '77']) expect(await found(me, q)).toEqual([date]);
  });

  it('leaves out one letter, and little words when there are others', async () => {
    const me = await newFamily().person();
    const { id: dacha } = await seed(me, at(2));
    await album(me, 'Дача', [dacha]);
    const text = await described(me, 'Мы на море', at(1));
    expect(await found(me, 'на даче')).toEqual([dacha]);
    expect(await found(me, 'я дача')).toEqual([dacha]);
    expect(await found(me, 'на')).toEqual([text]);
  });

  it('takes letters written as two characters, on either side', async () => {
    const me = await newFamily().person();
    const text = await described(me, 'Чай с Ёжиком'.normalize('NFD'), at(2));
    const tag = await tagged(me, 'чай', at(1));
    for (const form of ['NFC', 'NFD']) {
      expect(await found(me, 'чай'.normalize(form))).toEqual([text, tag]);
      expect(await found(me, 'ёжик'.normalize(form))).toEqual([text]);
    }
  });

  it('tells nothing of what the caller may not see', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const { id: mine } = await seed(me, at(5));
    await album(other, 'Сюрприз', [mine], { visibility: 'private' });
    await album(other, 'Прощание', [mine], { hidden: true });
    const secret = await described(other, 'Сюрприз', { ...at(4), visibility: 'private' });
    const stranger = await newFamily().person();
    await tagged(stranger, 'Сюрприз');
    expect(await found(me, 'сюрприз')).toEqual([]);
    await me.get(`/timeline/summary${ask('сюрприз')}`).expect(200, { months: [] });
    expect(await found(other, 'сюрприз')).toEqual([mine, secret]);
    for (const who of [me, other]) expect(await found(who, 'прощание')).toEqual([]);
  });

  it('takes confirmed names only, and no documents', async () => {
    const me = await newFamily().person();
    const anna = await seedPerson(me, 'Анна');
    const { id: suggested } = await seed(me);
    await seedFace(me, suggested, anna, { state: 'suggested' });
    const { id: removed } = await seed(me);
    await seedFace(me, removed, anna, { state: 'deleted' });
    const { id: document } = await seed(me, { kind: 'document' });
    await seedFace(me, document, anna);
    await seedTags(me, document, ['Анна']);
    expect(await found(me, 'анна')).toEqual([]);
  });

  it('narrows together with every condition of the filter', async () => {
    const family = newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const anna = await seedPerson(me, 'Анна');
    const old = { createdAt: '2026-01-01T00:00:00Z' };
    const a = await tagged(me, 'Дача', { ...at(4), ...old, visibility: 'private' });
    const b = await tagged(other, 'Дача', at(3));
    const c = await tagged(me, 'Дача', { ...at(2), ...old, kind: 'video' });
    await seed(me, at(1));
    await seedFace(me, b, anna);
    await seedTags(me, c, ['Лето']);
    await inFamily(me, (trx) =>
      trx
        .insertInto('favorite')
        .values({ ...me.ctx, assetId: c, marked: true })
        .execute(),
    );
    expect(await found(me, 'дача')).toEqual([a, b, c]);
    expect(await found(me, 'дача', '&owner=me')).toEqual([a, c]);
    expect(await found(me, 'дача', '&visibility=private')).toEqual([a]);
    expect(await found(me, 'дача', '&uploadedAfter=2026-06-01T00:00:00Z')).toEqual([b]);
    expect(await found(me, 'дача', '&kind=photo')).toEqual([a, b]);
    expect(await found(me, 'дача', '&favorite=true')).toEqual([c]);
    expect(await found(me, 'дача', `&person=${anna}`)).toEqual([b]);
    expect(await found(me, 'дача', `&tag=${encodeURIComponent('лето')}`)).toEqual([c]);
  });

  it('is the same for pages, counts, covers and neighbours', async () => {
    const me = await newFamily().person();
    const [first, between, last] = [
      await tagged(me, 'Дача', at(3)),
      (await seed(me, at(2))).id,
      await tagged(me, 'Дача', { ...at(1), kind: 'video' }),
    ];
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const more: string = `&limit=1${cursor ? `&cursor=${cursor}` : ''}`;
      const { body } = await me.get(`/timeline${ask('дача', more)}`).expect(200);
      paged.push(...body.items.map((item: { id: string }) => item.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(paged).toEqual([first, last]);
    const summary = await me.get(`/timeline/summary${ask('дача')}`).expect(200);
    expect(summary.body.months).toMatchObject([{ month: '2024-03', photos: 1, videos: 1 }]);
    await inFamily(me, async (trx) => {
      const rows = await trx.selectFrom('asset').select(['blobId']).execute();
      await trx
        .insertInto('blobDerivative')
        .values(
          rows.map(({ blobId }) => ({
            ...{ familyId: me.ctx.familyId, blobId, kind: 'thumb_512' },
            ...{ storageKey: `d/${blobId}`, mime: 'image/webp', size: 1, width: 1, height: 1 },
          })),
        )
        .execute();
    });
    const covers = await me.get(`/timeline/covers${ask('дача')}`).expect(200);
    expect(covers.body.months).toEqual([{ month: '2024-03', assetId: first, pictureVersion: 0 }]);
    const next = await me.get(`/assets/${first}/neighbors${ask('дача')}`).expect(200);
    expect(next.body).toEqual({ previous: null, next: last });
    // One that does not fit still has its place among those that do.
    const beside = await me.get(`/assets/${between}/neighbors${ask('дача')}`).expect(200);
    expect(beside.body).toEqual({ previous: first, next: last });
  });

  it('goes by the names of now', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    await seedTags(me, id, ['Огород']);
    const person = await seedPerson(me, 'Незнакомка');
    await seedFace(me, id, person);
    const albumId = await album(me, 'Разное', [id]);
    // As their routes, in modules this one may not reach, change them.
    await inFamily(me, async (trx) => {
      await trx.deleteFrom('assetTag').where('assetId', '=', id).execute();
      await trx.updateTable('person').set({ name: 'Зинаида' }).where('id', '=', person).execute();
      await trx.updateTable('album').set({ title: 'Каникулы' }).where('id', '=', albumId).execute();
    });
    await seedTags(me, id, ['Теплица']);
    await me.patch(`/assets/${id}`, { description: 'Рассвет' }).expect(200);
    for (const now of ['теплица', 'зинаида', 'каникулы', 'рассвет']) {
      expect(await found(me, now), now).toEqual([id]);
    }
    for (const before of ['огород', 'незнакомка', 'разное']) {
      expect(await found(me, before), before).toEqual([]);
    }
  });

  it.each([`q=${'x'.repeat(101)}`, 'q=%00', 'q=a%00b', 'q=aa&q=bb', 'q[]=aa', 'q[x]=aa'])(
    'refuses %s on every route',
    async (query) => {
      const me = await newFamily().person();
      const { id } = await seed(me);
      for (const path of [
        '/timeline',
        '/timeline/summary',
        '/timeline/covers',
        `/assets/${id}/neighbors`,
      ]) {
        const res = await me.get(`${path}?${query}`).expect(400);
        expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'q' } });
      }
    },
  );

  it('takes any text; one without a word limits nothing', async () => {
    const me = await newFamily().person();
    const { id } = await seed(me);
    for (const q of ['', '  ', '!?', 'д', '& | ! :* ( ) \' \\ "', '\u0301']) {
      expect(await found(me, q), q).toEqual([id]);
    }
    for (const q of ['½½', '٣٤', '東京', 'ab:*', "o'neil <b>", '1e5', 'aa '.repeat(12)]) {
      expect(await found(me, q), q).toEqual([]);
    }
    await me.get(`/timeline${ask(`  ${'x'.repeat(100)}  `)}`).expect(200);
  });
});
