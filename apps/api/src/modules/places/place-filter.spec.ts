import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import type { Auth } from '../identity/create-auth.js';
import { ownerDatabase } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { NamePlaces } from './name-places.js';
import {
  COMO,
  MOSCOW,
  type Spot,
  VARENNA,
  loadFixturePlaces,
  placeKit,
  unloadPlaces,
} from './testing.js';

const owner = ownerDatabase();
let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = placeKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await kit.startPlacesApp());
});
afterAll(async () => {
  await app.close();
  await unloadPlaces(owner);
  await owner.destroy();
});

const at = (day: number): Seed => ({
  takenAtLocal: `2024-03-${String(day).padStart(2, '0')}T10:00:00`,
});
/** A photo taken somewhere; null: with metadata that say nothing of where. */
const taken = async (who: Person, spot: Spot | null, o: Seed = {}) => {
  const { id, blobId } = await kit.seed(who, o);
  await kit.place(who, blobId, spot);
  return id;
};
/** What the timeline shows under these conditions, newest first. */
const shown = async (who: Person, query: string): Promise<string[]> => {
  const res = await who.get(`/timeline?${query}`).expect(200);
  return res.body.items.map((item: { id: string }) => item.id);
};

/** The cell of a spot, found the slow way round: by the map's own formula. */
function cell([latitude, longitude]: Spot, level: number): string {
  const sin = Math.sin((latitude * Math.PI) / 180);
  const x = Math.floor(((longitude + 180) / 360) * 2 ** level);
  const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** level);
  return `${level}.${x}.${y}`;
}

describe('the condition of a place', () => {
  let who: Person;
  let varenna: string;
  let como: string;
  let moscow: string;
  let nowhere: string;
  beforeEach(async () => {
    who = await kit.newFamily().person();
    varenna = await taken(who, VARENNA, at(4));
    como = await taken(who, COMO, at(3));
    moscow = await taken(who, MOSCOW, at(2));
    nowhere = await taken(who, null, at(1));
  });

  it('keeps the photos taken in a cell, however small or large', async () => {
    for (const level of [0, 3, 12, 24]) {
      expect(await shown(who, `place=${cell(MOSCOW, level)}`)).toContain(moscow);
    }
    expect(await shown(who, `place=${cell(VARENNA, 24)}`)).toEqual([varenna]);
    // The lake lies in one cell of 100 km.
    expect(await shown(who, `place=${cell(COMO, 8)}`)).toEqual([varenna, como]);
    expect(await shown(who, 'place=0.0.0')).toEqual([varenna, como, moscow]);
  });

  it('keeps the photos of all its cells', async () => {
    const [, a] = cell(VARENNA, 14).split(/^14\./);
    const [, b] = cell(COMO, 14).split(/^14\./);
    const [first, second] = [a!, b!].sort((l, r) => parseInt(l) - parseInt(r));
    expect(await shown(who, `place=14.${first}_${second}`)).toEqual([varenna, como]);
  });

  it('keeps those without a place', async () => {
    const bare = (await kit.seed(who, at(5))).id;
    const zero = await taken(who, [0, 0], at(6));
    const broken = await taken(who, [91, 10], at(7));
    expect(await shown(who, 'place=none')).toEqual([broken, zero, bare, nowhere]);
  });

  it('is the same condition for the numbers, the covers and the neighbors', async () => {
    const lake = `place=${cell(COMO, 8)}`;
    const summary = (await who.get(`/timeline/summary?${lake}`).expect(200)).body;
    expect(summary.months).toMatchObject([{ month: '2024-03', photos: 2, videos: 0 }]);
    // Only what has a preview can be a cover.
    await kit.inFamily(who, (trx) =>
      sql`insert into blob_derivative (blob_id, family_id, kind, storage_key, mime, size, width, height)
        select id, family_id, 'thumb_512', 'test/' || id, 'image/webp', 1, 512, 512 from blob
        where family_id = ${who.ctx.familyId}`.execute(trx),
    );
    const covers = (await who.get(`/timeline/covers?${lake}`).expect(200)).body;
    expect(covers.years).toHaveLength(1);
    expect([varenna, como]).toContain(covers.years[0].assetId);
    expect((await who.get(`/assets/${como}/neighbors?${lake}`).expect(200)).body).toEqual({
      previous: varenna,
      next: null,
    });
    expect((await who.get(`/assets/${nowhere}/neighbors?place=none`).expect(200)).body).toEqual({
      previous: null,
      next: null,
    });
  });

  it('goes together with the others', async () => {
    const clip = await taken(who, VARENNA, { kind: 'video', ...at(9) });
    const place = `place=${cell(VARENNA, 12)}`;
    expect(await shown(who, `${place}&kind=video`)).toEqual([clip]);
    expect(await shown(who, `${place}&owner=me&visibility=family`)).toEqual([clip, varenna]);
    expect(await shown(who, `${place}&favorite=true`)).toEqual([]);
  });

  it('shows nothing the caller does not see anyway', async () => {
    const family = kit.newFamily();
    const [me, other] = [await family.person(), await family.person()];
    await taken(other, VARENNA, { visibility: 'private' });
    await taken(other, VARENNA, { deleted: true });
    await taken(other, VARENNA, { kind: 'document' });
    const seen = await taken(other, VARENNA);
    expect(await shown(me, `place=${cell(VARENNA, 9)}`)).toEqual([seen]);
  });

  it.each([
    'place=x',
    'place=',
    'place=25.0.0',
    'place=NONE',
    'place=0.0.0&place=none',
    'place[]=none',
    'place[a]=none',
  ])('refuses %s', async (query) => {
    for (const route of ['/timeline', '/timeline/summary', '/timeline/covers']) {
      const res = await who.get(`${route}?${query}`).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'place' } });
    }
  });
});

describe('searching by the name of a place', () => {
  const ask = (who: Person, q: string) => shown(who, `q=${encodeURIComponent(q)}`);

  it('finds a town, its region and its country, in both languages and any form', async () => {
    await loadFixturePlaces(owner);
    const who = await kit.newFamily().person();
    const varenna = await taken(who, VARENNA, at(4));
    const como = await taken(who, COMO, at(3));
    const moscow = await taken(who, MOSCOW, at(2));
    await taken(who, null, at(1));
    expect(await ask(who, 'Варенна')).toEqual([]);
    await app.get(NamePlaces).run({ familyId: who.ctx.familyId });

    for (const q of ['Варенна', 'варенне', 'VARENNA', 'varenna', 'вар']) {
      expect(await ask(who, q), q).toEqual([varenna]);
    }
    for (const q of ['Италия', 'в Италии', 'italy', 'ломбардия', 'Lombardy']) {
      expect(await ask(who, q), q).toEqual([varenna, como]);
    }
    expect(await ask(who, 'москве')).toEqual([moscow]);
    expect(await ask(who, 'варенна москва')).toEqual([]);
    // In the list, but not of this family's.
    expect(await ask(who, 'Рим')).toEqual([]);
  });

  it('goes together with the other words, and with a description that says the same', async () => {
    await loadFixturePlaces(owner);
    const who = await kit.newFamily().person();
    const [both, place, text] = [
      await taken(who, VARENNA, at(3)),
      await taken(who, VARENNA, at(2)),
      await taken(who, null, at(1)),
    ];
    await app.get(NamePlaces).run({ familyId: who.ctx.familyId });
    await kit.seedFace(who, both, await kit.seedPerson(who, 'Бабушка'));
    await kit.inFamily(who, (trx) =>
      trx
        .updateTable('asset')
        .set({ description: 'Мечтаем о Варенне' })
        .where('id', '=', text)
        .execute(),
    );
    expect(await ask(who, 'бабушка варенна')).toEqual([both]);
    expect(await ask(who, 'варенна')).toEqual([both, place, text]);
  });

  it("finds nothing by somebody else's private photo", async () => {
    await loadFixturePlaces(owner);
    const family = kit.newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const secret = await taken(other, VARENNA, { visibility: 'private' });
    await app.get(NamePlaces).run({ familyId: me.ctx.familyId });
    expect(await ask(me, 'варенна')).toEqual([]);
    expect(await ask(other, 'варенна')).toEqual([secret]);
  });
});

describe('the place in the details', () => {
  const place = async (who: Person, id: string) =>
    (await who.get(`/assets/${id}/details`).expect(200)).body.place;

  it('is the coordinates, their cell and the names in both languages', async () => {
    await loadFixturePlaces(owner);
    const who = await kit.newFamily().person();
    const id = await taken(who, VARENNA);
    const unnamed = {
      ...{ latitude: 46.0103, longitude: 9.2837, cell: cell(VARENNA, 24) },
      ...{ town: null, region: null, country: null, byHand: false },
    };
    expect(await place(who, id)).toEqual(unnamed);
    await app.get(NamePlaces).run({ familyId: who.ctx.familyId });
    expect(await place(who, id)).toEqual({
      ...unnamed,
      town: { en: 'Varenna', ru: 'Варенна' },
      region: { en: 'Lombardy', ru: 'Ломбардия' },
      country: { en: 'Italy', ru: 'Италия' },
    });
  });

  it('is null without coordinates, and for those that are none', async () => {
    const who = await kit.newFamily().person();
    expect(await place(who, (await kit.seed(who)).id)).toBeNull();
    expect(await place(who, await taken(who, null))).toBeNull();
    expect(await place(who, await taken(who, [0, 0]))).toBeNull();
    expect(await place(who, await taken(who, [10, 181]))).toBeNull();
  });
});
