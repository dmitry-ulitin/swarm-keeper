import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { NAME_PLACES } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import type { Person } from '../assets/people.testing.js';
import { fixture } from '../assets/testing.js';
import type { Auth } from '../identity/create-auth.js';
import { ownerDatabase } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { loadPlaces, readGeoNames } from './geonames.js';
import { NamePlaces } from './name-places.js';
import { PlacesSafetyNet } from './places-safety-net.js';
import { MOSCOW, VARENNA, loadFixturePlaces, placeKit, unloadPlaces } from './testing.js';

describe('NamePlaces', () => {
  const owner = ownerDatabase();
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let job: NamePlaces;
  let net: PlacesSafetyNet;
  const kit = placeKit(() => ({ app, db, auth }));

  beforeAll(async () => {
    ({ app, db, auth } = await kit.startPlacesApp());
    job = app.get(NamePlaces);
    net = app.get(PlacesSafetyNet);
  });
  afterEach(() => unloadPlaces(owner));
  afterAll(async () => {
    await app.close();
    await owner.destroy();
  });

  const someone = () => kit.newFamily().person();
  const name = (who: Person) => job.run({ familyId: who.ctx.familyId });

  /** The English names of a family's photos, from south to north; no version: nobody looked. */
  const named = (who: Person) =>
    kit.inFamily(who, (trx) =>
      trx
        .selectFrom('photoMeta')
        .leftJoin('place as town', 'town.id', 'photoMeta.townId')
        .leftJoin('place as region', 'region.id', 'photoMeta.regionId')
        .leftJoin('place as country', 'country.id', 'photoMeta.countryId')
        .select(['town.nameEn as town', 'region.nameEn as region', 'country.nameEn as country'])
        .select('photoMeta.placesVersion as version')
        .orderBy('photoMeta.latitude')
        .execute(),
    );
  const queued = async (who: Person) => {
    const { rows } = await sql<{ n: number }>`select count(*)::int as n from pgboss.job
      where name = ${NAME_PLACES} and data->>'familyId' = ${who.ctx.familyId}`.execute(db);
    return rows[0]!.n;
  };

  it('names the photos of one family, and leaves another alone', async () => {
    await loadFixturePlaces(owner, 'one');
    const [mine, other] = [await someone(), await someone()];
    await kit.seedSpots(mine, [VARENNA, MOSCOW]);
    await kit.seedSpots(other, [VARENNA]);
    await name(mine);
    expect(await named(mine)).toEqual([
      { town: 'Varenna', region: 'Lombardy', country: 'Italy', version: 'one' },
      { town: 'Moscow', region: 'Moscow', country: 'Russia', version: 'one' },
    ]);
    expect(await named(other)).toMatchObject([{ town: null, version: null }]);
  });

  it('looks at a place in the sea once, and never at a photo without one', async () => {
    await loadFixturePlaces(owner, 'one');
    const who = await someone();
    await kit.seedSpots(who, [[30, -40], null, [0, 0]]);
    await name(who);
    const versions = (await named(who)).map(({ version }) => version);
    expect(versions).toEqual([null, 'one', null]);
    await net.run();
    expect(await queued(who)).toBe(0);
  });

  it('names everything again by another list', async () => {
    await loadFixturePlaces(owner, 'one');
    const who = await someone();
    await kit.seedSpots(who, [VARENNA]);
    await name(who);
    const rows = await readGeoNames(fixture('map/places'));
    await loadPlaces(
      owner,
      rows.filter((row) => row.name !== 'Varenna'),
      'two',
    );
    await name(who);
    expect(await named(who)).toMatchObject([{ town: 'Bellagio', version: 'two' }]);
  });

  it('names places given by hand, and again by another list, though no file waits', async () => {
    await loadFixturePlaces(owner, 'one');
    const who = await someone();
    const { id } = await kit.seed(who);
    await kit.givePlace(who, id, VARENNA);
    const given = () =>
      kit.inFamily(who, (trx) =>
        trx
          .selectFrom('assetPlace')
          .leftJoin('place as town', 'town.id', 'assetPlace.townId')
          .select(['town.nameEn as town', 'assetPlace.placesVersion as version'])
          .execute(),
      );
    await net.run();
    expect(await queued(who)).toBe(1);
    await name(who);
    expect(await given()).toEqual([{ town: 'Varenna', version: 'one' }]);
    const rows = await readGeoNames(fixture('map/places'));
    await loadPlaces(
      owner,
      rows.filter((row) => row.name !== 'Varenna'),
      'two',
    );
    await name(who);
    expect(await given()).toEqual([{ town: 'Bellagio', version: 'two' }]);
  });

  it('waits for a list when none is loaded', async () => {
    const who = await someone();
    await kit.seedSpots(who, [VARENNA]);
    await name(who);
    expect(await named(who)).toMatchObject([{ town: null, version: null }]);
    await net.run();
    expect(await queued(who)).toBe(0);
  });

  it('names more photos than fit one batch', async () => {
    await loadFixturePlaces(owner, 'one');
    const who = await someone();
    const spots = Array.from({ length: 2300 }, () => MOSCOW);
    await kit.seedSpots(who, spots);
    await name(who);
    const all = await named(who);
    expect(all).toHaveLength(2300);
    expect(all.every(({ town }) => town === 'Moscow')).toBe(true);
  });

  it('asks for families with photos the present list has not named', async () => {
    await loadFixturePlaces(owner, 'one');
    const [waits, done] = [await someone(), await someone()];
    await kit.seedSpots(waits, [VARENNA]);
    await kit.seedSpots(done, [MOSCOW]);
    await name(done);
    await net.run();
    expect([await queued(waits), await queued(done)]).toEqual([1, 0]);
  });
});
