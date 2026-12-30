import { Inject, Injectable } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { DATABASE, type DB, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import type { NamePlacesJob } from '../assets/index.js';
import { TownIndex } from './nearest.js';

/** Photos named in one transaction. */
const BATCH = 1000;

/** Where places are: those the files say, and those given by hand (A11i). */
const TABLES = [
  { table: sql.table('photo_meta'), id: sql.ref('blob_id') },
  { table: sql.table('asset_place'), id: sql.ref('asset_id') },
] as const;
type PlaceTable = (typeof TABLES)[number];

/**
 * Whether the list `version` has not named it yet: it is new, or named by another list. One in
 * the middle of the sea is named too, with nothing.
 */
const waiting = (version: string) =>
  sql`x24 is not null and places_version is distinct from ${version}`;

/** Whether any place of the family waits for a name. */
export async function anyToName(trx: Transaction<DB>, version: string): Promise<boolean> {
  const found = TABLES.map(
    ({ table }) => sql`exists (select from ${table} where ${waiting(version)})`,
  );
  const { rows } = await sql<{
    waits: boolean;
  }>`select ${sql.join(found, sql` or `)} as waits`.execute(trx);
  return rows[0]!.waits;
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
    for (const places of TABLES) {
      let named = BATCH;
      while (named === BATCH) named = await this.nameSome(places, familyId, version);
    }
  }

  private nameSome({ table, id }: PlaceTable, familyId: string, version: string): Promise<number> {
    return this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
      // Two workers share the photos instead of naming the same ones.
      const { rows: photos } = await sql<{ id: string; latitude: number; longitude: number }>`
        select ${id} as id, latitude, longitude from ${table}
        where ${waiting(version)} limit ${BATCH} for update skip locked`.execute(trx);
      if (photos.length === 0) return 0;
      const index = await this.index(version);
      if (!index) return 0; // Another list came meanwhile.
      const names = photos.map((photo) => index.name(photo.latitude, photo.longitude));
      await sql`update ${table} set town_id = named.town_id, region_id = named.region_id,
          country_id = named.country_id, places_version = ${version}
        from unnest(${photos.map((photo) => photo.id)}::uuid[],
          ${names.map((name) => name.townId)}::int[], ${names.map((name) => name.regionId)}::int[],
          ${names.map((name) => name.countryId)}::int[])
          as named(id, town_id, region_id, country_id)
        where ${id} = named.id`.execute(trx);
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
