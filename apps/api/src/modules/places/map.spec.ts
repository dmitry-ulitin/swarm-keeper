import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person, Seed } from '../assets/people.testing.js';
import { fixture, withCopy } from '../assets/testing.js';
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

interface Circle {
  place: string;
  latitude: number;
  longitude: number;
  count: number;
  assetId: string | null;
  pictureVersion: number;
}

const owner = ownerDatabase();
let app: INestApplication;
let db: Database;
let auth: Auth;
const kit = placeKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await kit.startPlacesApp());
  await loadFixturePlaces(owner);
});
afterAll(async () => {
  await app.close();
  await unloadPlaces(owner);
  await owner.destroy();
});

const SUVA: Spot = [-18.1368, 178.4253];
const at = (day: number): Seed => ({
  takenAtLocal: `2024-03-${String(day).padStart(2, '0')}T10:00:00`,
});
const taken = async (who: Person, spot: Spot | null, o: Seed = {}) => {
  const { id, blobId } = await kit.seed(who, o);
  await kit.place(who, blobId, spot);
  return id;
};
const name = (who: Person) => app.get(NamePlaces).run({ familyId: who.ctx.familyId });

const WORLD = 'west=-180&south=-90&east=180&north=90';
/** A square of some degrees around a spot. */
const around = ([latitude, longitude]: Spot, degrees = 0.005) =>
  `west=${longitude - degrees}&south=${latitude - degrees}` +
  `&east=${longitude + degrees}&north=${latitude + degrees}`;
const circles = async (who: Person, area: string, zoom: number, more = ''): Promise<Circle[]> =>
  (await who.get(`/map/circles?${area}&zoom=${zoom}${more}`).expect(200)).body.circles;
const summary = async (who: Person, query = '') =>
  (await who.get(`/map/summary?${query}`).expect(200)).body;
const place = async (who: Person, cells: string, more = '') =>
  (await who.get(`/map/place?place=${cells}${more}`).expect(200)).body;
const shown = async (who: Person, query: string): Promise<string[]> =>
  (await who.get(`/timeline?${query}`).expect(200)).body.items.map((i: { id: string }) => i.id);
const total = (all: Circle[]) => all.reduce((sum, { count }) => sum + count, 0);

describe('the circles of the map', () => {
  let who: Person;
  beforeEach(async () => {
    who = await kit.newFamily().person();
  });

  it('hold every photo with a place once, and exactly those their place finds', async () => {
    await kit.seedSpots(who, [VARENNA, VARENNA, COMO, MOSCOW, SUVA, null, [0, 0]]);
    const months = (await who.get('/timeline/summary').expect(200)).body.months;
    const all = months.reduce((sum: number, m: { photos: number }) => sum + m.photos, 0);
    expect(await summary(who)).toMatchObject({ placed: 5, unplaced: 2 });
    expect(all).toBe(7);
    for (const [area, zoom, count] of [
      [WORLD, 0, 5],
      [WORLD, 4, 5],
      [around(VARENNA, 0.25), 12, 3],
      [around(VARENNA), 18, 2],
    ] as const) {
      const found = await circles(who, area, zoom);
      expect(total(found), `zoom ${zoom}`).toBe(count);
      for (const circle of found) {
        expect(await shown(who, `place=${circle.place}`)).toHaveLength(circle.count);
        expect((await place(who, circle.place)).count).toBe(circle.count);
      }
    }
  });

  it('part as one comes closer, but for photos of one place', async () => {
    await kit.seedSpots(who, [...Array.from({ length: 10 }, () => VARENNA), COMO]);
    expect(await circles(who, WORLD, 2)).toHaveLength(1);
    expect((await circles(who, around(VARENNA, 0.25), 12)).map(({ count }) => count)).toEqual([
      10, 1,
    ]);
    const [one, ...rest] = await circles(who, around(VARENNA), 18);
    expect(rest).toEqual([]);
    expect(one!.count).toBe(10);
    expect(one!.latitude).toBeCloseTo(VARENNA[0], 4);
    expect(one!.longitude).toBeCloseTo(VARENNA[1], 4);
  });

  it('show the newest photo that is ready', async () => {
    const ready = await taken(who, VARENNA, at(5));
    await taken(who, VARENNA, at(4));
    const waiting = await taken(who, VARENNA, at(9));
    await taken(who, MOSCOW, { failed: true });
    await kit.inFamily(who, (trx) =>
      trx.updateTable('asset').set({ status: 'processing' }).where('id', '=', waiting).execute(),
    );
    expect(await circles(who, WORLD, 4)).toMatchObject([
      { count: 3, assetId: ready },
      { count: 1, assetId: null },
    ]);
  });

  it('know nothing of what the caller does not see', async () => {
    const family = kit.newFamily();
    const [me, other] = [await family.person(), await family.person()];
    const seen = await taken(other, COMO, at(1));
    await taken(other, COMO, { visibility: 'private', ...at(2) });
    await taken(other, MOSCOW, { visibility: 'private' });
    await taken(other, SUVA, { deleted: true });
    await taken(other, SUVA, { kind: 'document' });
    await taken(await kit.newFamily().person(), SUVA);
    await name(me);
    const mine = await circles(me, WORLD, 0);
    expect(mine).toMatchObject([{ count: 1, assetId: seen }]);
    expect(mine[0]!.latitude).toBeCloseTo(COMO[0], 3);
    const { placed, unplaced, bounds } = await summary(me);
    expect({ placed, unplaced }).toEqual({ placed: 1, unplaced: 0 });
    expect(bounds.north).toBe(bounds.south);
    // The whole world: the private photos are in it, and in none of the answers.
    expect(await place(me, '0.0.0')).toMatchObject({
      ...{ count: 1, town: { en: 'Como' }, country: { en: 'Italy' }, otherTowns: 0, bounds },
      towns: [{ name: { en: 'Como' }, count: 1 }],
    });
    expect(await summary(other)).toMatchObject({ placed: 3 });
  });

  it('are looked for on both sides of the 180th meridian', async () => {
    await kit.seedSpots(who, [SUVA, [-17, -179.5], VARENNA]);
    const found = await circles(who, 'west=170&south=-30&east=-170&north=0', 5);
    expect(total(found)).toBe(2);
    expect((await summary(who, 'q=')).bounds.west).toBeCloseTo(VARENNA[1], 3);
  });

  it('take the search and the conditions of the timeline', async () => {
    const lake = await taken(who, VARENNA);
    const city = await taken(who, MOSCOW);
    const nowhere = await taken(who, null);
    await name(who);
    const ivan = await kit.seedPerson(who, 'Иван');
    await kit.seedFace(who, lake, ivan);
    await kit.seedTags(who, city, ['Зима']);
    await kit.seedTags(who, nowhere, ['Зима']);
    await who.post('/assets/favorite', { ids: [city], favorite: true });
    for (const [query, asset, unplaced] of [
      [`q=${encodeURIComponent('варенна')}`, lake, 0],
      [`person=${ivan}`, lake, 0],
      [`tag=${encodeURIComponent('зима')}`, city, 1],
      ['favorite=true', city, 0],
    ] as const) {
      const found = await circles(who, WORLD, 3, `&${query}`);
      expect(found, query).toMatchObject([{ count: 1, assetId: asset }]);
      expect(await summary(who, query)).toMatchObject({ placed: 1, unplaced });
      expect((await place(who, '0.0.0', `&${query}`)).count).toBe(1);
    }
  });

  it.each([
    ['zoom', `${WORLD}`],
    ['zoom', `${WORLD}&zoom=1.5`],
    ['zoom', `${WORLD}&zoom=19`],
    ['zoom', `${WORLD}&zoom=-1`],
    ['zoom', `${WORLD}&zoom=3&zoom=4`],
    // 65,536 cells.
    ['zoom', `${WORLD}&zoom=5`],
    ['west', 'west=x&south=0&east=1&north=1&zoom=3'],
    ['west', 'west=-181&south=0&east=1&north=1&zoom=3'],
    ['west', 'west=&south=0&east=1&north=1&zoom=3'],
    ['north', 'west=0&south=0&east=1&zoom=3'],
    ['north', 'west=0&south=0&east=1&north=91&zoom=3'],
    ['south', 'west=0&south=2&east=1&north=1&zoom=3'],
    ['tag', `${WORLD}&zoom=3&tag=`],
  ])('refuse a wrong %s: %s', async (field, query) => {
    const res = await who.get(`/map/circles?${query}`).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field } });
  });
});

describe('the summary of the map', () => {
  it('has the bounds of all photos, over the 180th meridian when that is narrower', async () => {
    const who = await kit.newFamily().person();
    expect(await summary(who)).toEqual({ placed: 0, unplaced: 0, bounds: null });
    await kit.seedSpots(who, [null]);
    expect(await summary(who)).toEqual({ placed: 0, unplaced: 1, bounds: null });
    await kit.seedSpots(who, [SUVA, [-17, -179.5]]);
    const { bounds } = await summary(who);
    expect(bounds.west).toBeCloseTo(178.4253, 3);
    expect(bounds.east).toBeCloseTo(-179.5, 3);
    expect(bounds.south).toBeCloseTo(-18.1368, 3);
    expect(bounds.north).toBeCloseTo(-17, 3);
  });
});

describe('a place of the map', () => {
  const VILLAGE: Spot = [45.99437, 9.33399];
  const LECCO: Spot = [45.85589, 9.39704];
  const ROME: Spot = [41.89193, 12.51133];
  const times = (n: number, spot: Spot) => Array.from({ length: n }, () => spot);
  const at0 = async (spots: Spot[]) => {
    const who = await kit.newFamily().person();
    await kit.seedSpots(who, spots);
    await name(who);
    return place(who, '0.0.0');
  };

  it('is called by the narrowest name its photos share', async () => {
    expect(await at0([VARENNA, VARENNA])).toMatchObject({
      town: { en: 'Varenna', ru: 'Варенна' },
      region: { en: 'Lombardy', ru: 'Ломбардия' },
      country: { en: 'Italy', ru: 'Италия' },
      towns: [{ name: { en: 'Varenna', ru: 'Варенна' }, count: 2 }],
      otherTowns: 0,
    });
    expect(await at0([VARENNA, COMO])).toMatchObject({ town: null, region: { en: 'Lombardy' } });
    expect(await at0([VARENNA, ROME])).toMatchObject({ region: null, country: { en: 'Italy' } });
    const several = await at0([VARENNA, MOSCOW]);
    expect(several).toMatchObject({ town: null, region: null, country: null });
  });

  it('names its three towns with the most photos, and counts the others', async () => {
    const spots = [VILLAGE, ...times(2, LECCO), ...times(2, COMO), ...times(3, VARENNA)];
    expect(await at0(spots)).toMatchObject({
      count: 8,
      towns: [
        { name: { en: 'Varenna' }, count: 3 },
        { name: { en: 'Como' }, count: 2 },
        { name: { en: 'Lecco' }, count: 2 },
      ],
      otherTowns: 1,
    });
  });

  it('is called by those of its photos that have a name', async () => {
    const mixed = await at0([VARENNA, [30, -40]]);
    expect(mixed).toMatchObject({ count: 2, town: { en: 'Varenna' }, country: { en: 'Italy' } });
    const sea = { town: null, region: null, country: null, towns: [], otherTowns: 0 };
    expect(await at0([[30, -40]])).toMatchObject({ count: 1, ...sea });
  });

  it('has bounds, of a point when all were taken at one', async () => {
    const point = (await at0(times(10, VARENNA))).bounds;
    expect(point.west).toBe(point.east);
    expect(point.south).toBe(point.north);
    const lake = (await at0([VARENNA, COMO])).bounds;
    expect(lake.north).toBeCloseTo(VARENNA[0], 3);
    expect(lake.west).toBeCloseTo(COMO[1], 3);
  });

  it('may have nothing left', async () => {
    const who = await kit.newFamily().person();
    await kit.seedSpots(who, [MOSCOW]);
    expect(await place(who, '0.0.0', '&kind=video')).toEqual({
      ...{ count: 0, town: null, region: null, country: null },
      ...{ towns: [], otherTowns: 0, bounds: null },
    });
  });

  it.each(['', 'place=none', 'place=x', 'place=0.0.0&place=0.0.0'])(
    'refuses "%s"',
    async (query) => {
      const who = await kit.newFamily().person();
      const res = await who.get(`/map/place?${query}`).expect(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'place' } });
    },
  );
});

describe('the map itself', () => {
  let who: Person;
  beforeAll(async () => {
    who = await kit.newFamily().person();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is read in parts', async () => {
    vi.stubEnv('MAP_DIR', fixture('map'));
    const file = await readFile(fixture('map/world.pmtiles'));
    const part = await who.get('/map/world.pmtiles').set('Range', 'bytes=0-126').expect(206);
    expect(part.headers['content-range']).toBe(`bytes 0-126/${file.length}`);
    expect(part.headers['cache-control']).toBe('private, no-cache');
    // A strong one: the reader of the map notices by it that the file was replaced.
    expect(part.headers['etag']).toMatch(/^"/);
    expect(part.body).toEqual(file.subarray(0, 127));
    expect(part.body.subarray(0, 7).toString()).toBe('PMTiles');
    const whole = await who.get('/map/world.pmtiles').expect(200);
    expect(whole.headers['content-length']).toBe(String(file.length));
    const range = `bytes=${file.length}-`;
    const past = await who.get('/map/world.pmtiles').set('Range', range).expect(416);
    expect(past.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'range' } });
  });

  it('is there for the family only', async () => {
    vi.stubEnv('MAP_DIR', fixture('map'));
    await request(app.getHttpServer()).get('/map/world.pmtiles').expect(401);
  });

  it('may not be installed', async () => {
    vi.stubEnv('MAP_DIR', '/nowhere');
    const res = await who.get('/map/world.pmtiles').expect(404);
    expect(res.body).toEqual({ code: 'MAP_NOT_INSTALLED', params: {} });
    // Everything else about places goes on without it.
    expect(await summary(who)).toMatchObject({ placed: 0 });
  });

  it('may be replaced while the API runs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), '.map-'));
    try {
      vi.stubEnv('MAP_DIR', dir);
      await copyFile(fixture('map/world.pmtiles'), path.join(dir, 'world.pmtiles'));
      const before = await who.get('/map/world.pmtiles').set('Range', 'bytes=0-6').expect(206);
      await writeFile(path.join(dir, 'world.pmtiles'), 'another map');
      const after = await who.get('/map/world.pmtiles').set('Range', 'bytes=0-6').expect(206);
      expect(after.body.toString()).toBe('another');
      expect(after.headers['etag']).not.toBe(before.headers['etag']);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

it('a circle tells the version of its picture (A8c)', async () => {
  const who = await kit.newFamily().person();
  const id = await taken(who, SUVA);
  expect(await circles(who, WORLD, 2)).toMatchObject([{ assetId: id, pictureVersion: 0 }]);
  await withCopy(app, who.ctx, id);
  // The place comes from the copy's own row, as the job makes it.
  await kit.inFamily(who, async (trx) => {
    const { blobId } = await trx
      .selectFrom('asset')
      .select('blobId')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('photoMeta')
      .values({ familyId: who.ctx.familyId, blobId, latitude: SUVA[0], longitude: SUVA[1] })
      .execute();
  });
  expect(await circles(who, WORLD, 2)).toMatchObject([{ assetId: id, pictureVersion: 1 }]);
});
