import type { INestApplication } from '@nestjs/common';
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

const WORLD = 'west=-180&south=-90&east=180&north=90';
/** Como and Varenna. */
const LAKE = 'west=9&south=45.7&east=9.4&north=46.1';

describe('a place given by hand', () => {
  const owner = ownerDatabase();
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  const kit = placeKit(() => ({ app, db, auth }));
  let family: ReturnType<typeof kit.newFamily>;
  let who: Person;
  /** The file says Varenna, somebody said Moscow; the file says nothing, and Como; as the file says. */
  let moved: string;
  let given: string;
  let alone: string;
  let nowhere: string;

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startPlacesApp());
    await loadFixturePlaces(owner);
  });
  afterAll(async () => {
    await app.close();
    await unloadPlaces(owner);
    await owner.destroy();
  });

  const taken = async (spot: Spot | null, o: Seed = {}) => {
    const { id, blobId } = await kit.seed(who, o);
    await kit.place(who, blobId, spot);
    return id;
  };
  const name = () => app.get(NamePlaces).run({ familyId: who.ctx.familyId });
  const body = async (path: string) => (await who.get(path).expect(200)).body;
  const shown = async (query: string): Promise<string[]> =>
    (await body(`/timeline?${query}`)).items.map(({ id }: { id: string }) => id).sort();

  beforeEach(async () => {
    family = kit.newFamily();
    who = await family.person();
    moved = await taken(VARENNA);
    given = await taken(null);
    alone = await taken(VARENNA);
    nowhere = await taken(null);
    await kit.givePlace(who, moved, MOSCOW);
    await kit.givePlace(who, given, COMO);
    await name();
  });

  it('is where the summary, the circles, the panel and the timeline have the photo', async () => {
    expect(await body('/map/summary')).toMatchObject({ placed: 3, unplaced: 1 });
    for (const [area, zoom] of [
      [WORLD, 0],
      [WORLD, 4],
      [LAKE, 11],
    ] as const) {
      const { circles } = await body(`/map/circles?${area}&zoom=${zoom}`);
      expect(circles.length, `zoom ${zoom}`).toBeGreaterThan(0);
      for (const { place, count } of circles) {
        expect(await shown(`place=${place}`)).toHaveLength(count);
        expect((await body(`/map/place?place=${place}`)).count).toBe(count);
      }
    }
    const near = [LAKE, 'west=37.5&south=55.6&east=37.8&north=55.9'];
    const all = await Promise.all(near.map((area) => body(`/map/circles?${area}&zoom=11`)));
    const found = await Promise.all(
      all
        .flatMap(({ circles }) => circles)
        .map(async ({ place }: { place: string }) => [
          (await body(`/map/place?place=${place}`)).town.en,
          await shown(`place=${place}`),
        ]),
    );
    expect(Object.fromEntries(found)).toEqual({
      ...{ Varenna: [alone], Moscow: [moved], Como: [given] },
    });
  });

  it('is a place where the file has none', async () => {
    expect(await shown('place=none')).toEqual([nowhere]);
  });

  it('is what a search finds, and not the place of the file', async () => {
    expect(await shown('q=Varenna')).toEqual([alone]);
    expect(await shown('q=Moscow')).toEqual([moved]);
    expect(await shown(`q=${encodeURIComponent('Италия')}`)).toEqual([given, alone].sort());
  });

  it('is told in the details, with who said so', async () => {
    expect((await body(`/assets/${moved}/details`)).place).toMatchObject({
      ...{ latitude: MOSCOW[0], longitude: MOSCOW[1], byHand: true },
      ...{ town: { ru: 'Москва' }, country: { en: 'Russia' } },
    });
    expect((await body(`/assets/${alone}/details`)).place).toMatchObject({
      ...{ latitude: VARENNA[0], town: { en: 'Varenna' }, byHand: false },
    });
    expect((await body(`/assets/${nowhere}/details`)).place).toBeNull();
    const { cell } = (await body(`/assets/${moved}/details`)).place;
    expect(await shown(`place=${cell}`)).toEqual([moved]);
  });

  it('far from everything has no names, not those of the file', async () => {
    const sea = await taken(VARENNA);
    await kit.givePlace(who, sea, [30, -40]);
    await name();
    expect((await body(`/assets/${sea}/details`)).place).toMatchObject({
      ...{ latitude: 30, longitude: -40, town: null, region: null, country: null },
    });
    expect(await shown('q=Varenna')).toEqual([alone]);
    const [circle] = (await body('/map/circles?west=-50&south=20&east=-30&north=40&zoom=4'))
      .circles;
    expect(await body(`/map/place?place=${circle.place}`)).toMatchObject({
      ...{ count: 1, town: null, country: null, towns: [] },
    });
  });

  it('is of one record, not of everybody who has the same file', async () => {
    const { blobId } = await kit.inFamily(who, (trx) =>
      trx.selectFrom('asset').where('id', '=', moved).select('blobId').executeTakeFirstOrThrow(),
    );
    const twin = (await kit.seed(await family.person(), { blobId })).id;
    expect((await body(`/assets/${twin}/details`)).place.town.en).toBe('Varenna');
    expect((await body(`/assets/${moved}/details`)).place.town.en).toBe('Moscow');
  });
});
