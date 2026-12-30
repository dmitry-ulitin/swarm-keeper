// Test helpers for places: an app with names, photos taken somewhere, and the list taken away.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Database } from '../../database/index.js';
import { AssetsModule } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import { type Person, peopleKit } from '../assets/people.testing.js';
import { fixture } from '../assets/testing.js';
import type { Auth } from '../identity/create-auth.js';
import { startAuthApp } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsModule } from '../jobs/index.js';
import { StorageModule } from '../storage/index.js';
import { loadPlaces, readGeoNames } from './geonames.js';
import { PlacesModule } from './places.module.js';

/** Latitude and longitude. */
export type Spot = readonly [latitude: number, longitude: number];

export const VARENNA: Spot = [46.0103, 9.2837];
export const COMO: Spot = [45.8081, 9.0852];
export const MOSCOW: Spot = [55.75, 37.62];

/** Families with photos taken somewhere, for a places app the spec starts (read lazily). */
export function placeKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const kit = peopleKit(env);

  const startPlacesApp = () =>
    startAuthApp([], {
      imports: [StorageModule, JobsModule.forRoot({ worker: false }), AssetsModule, PlacesModule],
    });

  /** Where the camera of an asset seeded before was; null: it did not say. */
  const place = (who: Pick<Person, 'ctx'>, blobId: string, spot: Spot | null) =>
    kit.inFamily(who, (trx) =>
      trx
        .insertInto('photoMeta')
        .values({
          ...{ blobId, familyId: who.ctx.familyId, raw: '{}' },
          ...{ latitude: spot?.[0] ?? null, longitude: spot?.[1] ?? null },
        })
        .execute(),
    );

  /** A place given by hand, straight into the database; nobody has named it yet. */
  const givePlace = (who: Pick<Person, 'ctx'>, assetId: string, [latitude, longitude]: Spot) =>
    kit.inFamily(who, (trx) =>
      trx
        .insertInto('assetPlace')
        .values({ assetId, familyId: who.ctx.familyId, latitude, longitude })
        .execute(),
    );

  /** A ready photo for each of the spots, all at once. */
  const seedSpots = (who: Pick<Person, 'ctx'>, spots: readonly (Spot | null)[]) =>
    kit.inFamily(who, async (trx) => {
      const { familyId, userId } = who.ctx;
      const blobs = await trx
        .insertInto('blob')
        .values(
          spots.map(() => ({
            ...{ familyId, sha256: randomBytes(32).toString('hex'), size: 10 },
            ...{ mime: 'image/jpeg', storageKey: `test/${randomUUID()}` },
            processingStatus: 'ready',
          })),
        )
        .returning('id')
        .execute();
      await trx
        .insertInto('photoMeta')
        .values(
          blobs.map(({ id }, i) => ({
            ...{ blobId: id, familyId, raw: '{}' },
            ...{ latitude: spots[i]?.[0] ?? null, longitude: spots[i]?.[1] ?? null },
          })),
        )
        .execute();
      await trx
        .insertInto('asset')
        .values(
          blobs.map(({ id }) => ({
            ...{ familyId, ownerId: userId, blobId: id, kind: 'photo' },
            ...{ originalName: 'a.jpg', status: 'ready', visibility: 'family' },
          })),
        )
        .execute();
    });

  return { ...kit, startPlacesApp, place, givePlace, seedSpots };
}

/** Loads the small list of the fixtures, as `version`. */
export async function loadFixturePlaces(owner: Database, version = 'test'): Promise<void> {
  await loadPlaces(owner, await readGeoNames(fixture('map/places')), version);
}

/** Leaves the installation without names, as the other specs expect it. */
export async function unloadPlaces(owner: Database): Promise<void> {
  await owner.deleteFrom('placeList').execute();
  await owner.deleteFrom('place').execute();
}
