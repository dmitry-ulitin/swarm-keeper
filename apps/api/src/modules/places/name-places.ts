import { Inject, Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { DATABASE, type DB, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import type { NamePlacesJob } from '../assets/index.js';
import { TownIndex } from './nearest.js';

/** Photos named in one transaction. */
const BATCH = 1000;

/**
 * Photos with a place that the list `version` has not named yet: uploaded since, or named by
 * another list. One in the middle of the sea is named too, with nothing.
 */
export function toName(trx: Transaction<DB>, version: string) {
  return trx
    .selectFrom('photoMeta')
    .where('x24', 'is not', null)
    .where('placesVersion', 'is distinct from', version);
}

/** The list the installation has now; null: none was loaded (`pnpm places:load`). */
export async function placesVersion(db: Database): Promise<string | null> {
  const list = await db.selectFrom('placeList').select('version').executeTakeFirst();
  return list?.version ?? null;
}

/**
 * Names the places of a family's photos (A11h): the nearest town of GeoNames with its region and
 * country. The towns stay in memory until there is another list. Runs as the system actor.
 */
@Injectable()
export class NamePlaces {
  private towns?: { version: string; index: TownIndex };

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
  ) {}

  async run({ familyId }: NamePlacesJob): Promise<void> {
    const version = await placesVersion(this.db);
    if (version === null) return; // The safety net asks again once there is a list.
    let named = BATCH;
    while (named === BATCH) named = await this.nameSome(familyId, version);
  }

  private nameSome(familyId: string, version: string): Promise<number> {
    return this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
      const photos = await toName(trx, version)
        .select(['blobId', 'latitude', 'longitude'])
        .limit(BATCH)
        // Two workers share the photos instead of naming the same ones.
        .forUpdate()
        .skipLocked()
        .execute();
      if (photos.length === 0) return 0;
      const index = await this.index(version);
      if (!index) return 0; // Another list came meanwhile.
      const names = photos.map((photo) => index.name(photo.latitude!, photo.longitude!));
      await sql`update photo_meta set town_id = named.town_id, region_id = named.region_id,
          country_id = named.country_id, places_version = ${version}
        from unnest(${photos.map((photo) => photo.blobId)}::uuid[],
          ${names.map((name) => name.townId)}::int[], ${names.map((name) => name.regionId)}::int[],
          ${names.map((name) => name.countryId)}::int[])
          as named(blob_id, town_id, region_id, country_id)
        where photo_meta.blob_id = named.blob_id`.execute(trx);
      return photos.length;
    });
  }

  private async index(version: string): Promise<TownIndex | null> {
    if (this.towns?.version === version) return this.towns.index;
    // The version and the towns in one query: a list may be replaced between two.
    const { rows } = await sql<{
      version: string;
      id: number;
      latitude: number;
      longitude: number;
      regionId: number | null;
      countryId: number | null;
    }>`select (select version from place_list) as version,
        id, latitude, longitude, region_id as "regionId", country_id as "countryId"
      from place where kind = 'town'`.execute(this.db);
    if (rows.some((row) => row.version !== version)) return null;
    this.towns = { version, index: new TownIndex(rows) };
    return this.towns.index;
  }
}
