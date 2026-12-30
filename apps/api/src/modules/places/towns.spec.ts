import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { fixture } from '../assets/testing.js';
import type { Auth } from '../identity/create-auth.js';
import { ownerDatabase } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { type PlaceRow, loadPlaces, readGeoNames } from './geonames.js';
import { VARENNA, placeKit, unloadPlaces } from './testing.js';

/** The towns GeoNames calls Naples, with their numbers of people. */
const NAPLES = [
  [5128276, 42.61535, -77.40249, 1019],
  [5778807, 40.42691, -109.4993, 2212],
  [3172394, 40.85216, 14.26811, 909048],
  [4165565, 26.14234, -81.79596, 21512],
  [4713782, 33.20318, -94.68021, 1339],
] as const;

const town = (id: number, name: string, nameRu: string, population: number): PlaceRow => ({
  ...{ id, kind: 'town', name, nameEn: name, nameRu, population },
  ...{ latitude: 10, longitude: 10, regionId: null, countryId: null },
});

describe('towns', () => {
  const owner = ownerDatabase();
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let who: Person;
  const kit = placeKit(() => ({ app, db, auth }));

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startPlacesApp());
    // Who only looks at photos may look for towns too.
    who = await kit.newFamily().person('viewer');
    await loadPlaces(
      owner,
      [
        ...(await readGeoNames(fixture('map/places'))),
        ...NAPLES.map(([id, latitude, longitude, population]) => ({
          ...town(id, 'Naples', 'Неаполь', population),
          ...{ latitude, longitude },
        })),
        town(1, 'Romeville', 'Ромевиль', 5_000_000),
        town(2, 'Orël', 'Орёл', 300_000),
        town(3, 'San Marino Alto', 'Сан-Марино-Альто', 300),
        ...Array.from({ length: 12 }, (_, i) => town(100 + i, `Zed ${i}`, `Зед ${i}`, i)),
      ],
      'towns',
    );
  });
  afterAll(async () => {
    await app.close();
    await unloadPlaces(owner);
    await owner.destroy();
  });

  interface Found {
    id: number;
    town: { en: string; ru: string };
    region: { en: string } | null;
    country: { en: string } | null;
    latitude: number;
  }
  const find = async (q: string): Promise<Found[]> =>
    (await who.get(`/map/towns?q=${encodeURIComponent(q)}`).expect(200)).body.towns;
  const names = async (q: string) => (await find(q)).map((found) => found.town.en);
  const point = (latitude: number | string, longitude: number | string) =>
    who.get(`/map/name?latitude=${latitude}&longitude=${longitude}`);

  it('of one name come with the largest first', async () => {
    const people = [909048, 21512, 2212, 1339, 1019];
    const inOrder = people.map((n) => NAPLES.find((naples) => naples[3] === n)![0]);
    expect((await find('Неаполь')).map(({ id }) => id)).toEqual(inOrder);
    expect((await find('naples')).map(({ id }) => id)).toEqual(inOrder);
  });

  it('called exactly so come before larger ones that begin so', async () => {
    expect(await names('Rome')).toEqual(['Rome', 'Romeville']);
    expect(await names('Rom')).toEqual(['Romeville', 'Rome']);
  });

  it('are found by any of their names, from the beginning, with where they are', async () => {
    expect(await find('варен')).toEqual([
      {
        ...{ id: 3164701, latitude: 46.01078, longitude: 9.28465 },
        town: { en: 'Varenna', ru: 'Варенна' },
        region: { en: 'Lombardy', ru: 'Ломбардия' },
        country: { en: 'Italy', ru: 'Италия' },
      },
    ]);
    expect(await names('орел')).toEqual(['Orël']);
    expect(await names('Орёл')).toEqual(['Orël']);
  });

  it('have all the words, and are neither regions nor countries', async () => {
    expect(await names('san marino')).toEqual(['San Marino Alto']);
    expect(await names('san moscow')).toEqual([]);
    expect(await names('Lombardy')).toEqual([]);
    expect(await names('Italy')).toEqual([]);
  });

  it('are ten at most, and none for what has no words', async () => {
    expect(await names('zed')).toHaveLength(10);
    expect(await names('!?')).toEqual([]);
  });

  it('refuse no text, and too much of it', async () => {
    await who.get('/map/towns').expect(400);
    await who.get('/map/towns?q=%20').expect(400);
    const res = await who.get(`/map/towns?q=${'a'.repeat(101)}`).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'q' } });
  });

  it('name a point as the worker names a photo', async () => {
    expect((await point(...VARENNA).expect(200)).body).toEqual({
      town: { en: 'Varenna', ru: 'Варенна' },
      region: { en: 'Lombardy', ru: 'Ломбардия' },
      country: { en: 'Italy', ru: 'Италия' },
    });
    const nothing = { town: null, region: null, country: null };
    expect((await point(30, -40).expect(200)).body).toEqual(nothing);
    // Some 95 km from Suva, over the 180th meridian from nothing: its region and country only.
    expect((await point(-18.13, 179.3).expect(200)).body).toMatchObject({
      ...{ town: null, country: { en: 'Fiji' } },
    });
    expect((await point(90, 180).expect(200)).body).toEqual(nothing);
  });

  it.each([
    ['91', '0', 'latitude'],
    ['x', '0', 'latitude'],
    ['1', '180.5', 'longitude'],
    ['1', '', 'longitude'],
  ])('refuse the point %s, %s', async (latitude, longitude, field) => {
    const res = await point(latitude, longitude).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field } });
  });

  it('are none when no list is loaded', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    await unloadPlaces(owner);
    expect(await names('Rome')).toEqual([]);
    expect((await point(...VARENNA).expect(200)).body.town).toBeNull();
    await loadPlaces(owner, rows, 'towns');
  });
});
