import { type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import { type PlaceName, placeName, searchWords, wordQuery } from '../assets/index.js';
import { type Named, TownIndex } from './nearest.js';

export interface Spot {
  latitude: number;
  longitude: number;
}

export interface Names {
  town: PlaceName | null;
  region: PlaceName | null;
  country: PlaceName | null;
}

export interface FoundTown extends Names, Spot {
  id: number;
}

const MAX_TOWNS = 10;
const NOTHING: Named = { townId: null, regionId: null, countryId: null };

/** The names of the joined `town`, `region` and `country`, for `namesOf`. */
export const NAMES = sql`town.name_en as "townEn", town.name_ru as "townRu",
  region.name_en as "regionEn", region.name_ru as "regionRu",
  country.name_en as "countryEn", country.name_ru as "countryRu"`;

export type NameColumns = Record<
  'townEn' | 'townRu' | 'regionEn' | 'regionRu' | 'countryEn' | 'countryRu',
  string | null
>;

export const namesOf = (row: NameColumns): Names => ({
  town: placeName(row.townEn, row.townRu),
  region: placeName(row.regionEn, row.regionRu),
  country: placeName(row.countryEn, row.countryRu),
});

/**
 * Towns with all the words of `text` in their names, in English, Russian or as they are called
 * there, from the beginning of a word: those called exactly so first, then the largest.
 */
export async function findTowns(trx: Transaction<DB>, text: string): Promise<FoundTown[]> {
  const words = searchWords(text.normalize('NFC'));
  if (words.length === 0) return [];
  const has = words.map((word) => sql`town.search_words @@ ${wordQuery(word)}`);
  const same = (name: string) =>
    sql`replace(lower(${sql.ref(`town.${name}`)}), 'ё', 'е') = replace(lower(${text}), 'ё', 'е')`;
  const { rows } = await sql<NameColumns & Spot & { id: number }>`
    select town.id, town.latitude, town.longitude, ${NAMES}
    from place as town
      left join place as region on region.id = town.region_id
      left join place as country on country.id = town.country_id
    where town.kind = 'town' and ${sql.join(has, sql` and `)}
    order by (${same('name')} or ${same('name_en')} or ${same('name_ru')}) desc,
      town.population desc, town.id
    limit ${MAX_TOWNS}`.execute(trx);
  return rows.map((row) => ({
    ...{ id: row.id, latitude: row.latitude, longitude: row.longitude },
    ...namesOf(row),
  }));
}

/**
 * The names of spots by the worker's own rule (`TownIndex`), and the list they are from; null
 * when there is none, or another one came meanwhile: the worker names them then. The towns are
 * read as they are needed, in belts of a degree: the API does not keep the world in memory.
 */
export async function nameSpots(
  trx: Transaction<DB>,
  spots: readonly Spot[],
): Promise<{ version: string | null; names: Named[] }> {
  const unnamed = { version: null, names: spots.map(() => NOTHING) };
  const list = await trx.selectFrom('placeList').select('version').executeTakeFirst();
  if (!list || spots.length === 0) return unnamed;
  // A town within 100 km is less than a degree of latitude away.
  const belts = new Set(
    spots.flatMap(({ latitude }) => [-1, 0, 1].map((by) => Math.floor(latitude) + by)),
  );
  const { rows } = await sql<{
    version: string;
    id: number;
    latitude: number;
    longitude: number;
    regionId: number | null;
    countryId: number | null;
  }>`select (select version from place_list) as version,
      id, latitude, longitude, region_id as "regionId", country_id as "countryId"
    from place where kind = 'town' and floor(latitude)::int = any(${[...belts]}::int[])`.execute(
    trx,
  );
  if (rows.some(({ version }) => version !== list.version)) return unnamed;
  const index = new TownIndex(rows);
  return {
    version: list.version,
    names: spots.map(({ latitude, longitude }) => index.name(latitude, longitude)),
  };
}

export async function nameOf(trx: Transaction<DB>, spot: Spot): Promise<Names> {
  const { townId, regionId, countryId } = (await nameSpots(trx, [spot])).names[0]!;
  const { rows } = await sql<NameColumns>`select ${NAMES}
    from (select ${townId}::int as town_id, ${regionId}::int as region_id,
        ${countryId}::int as country_id) as named
      left join place as town on town.id = named.town_id
      left join place as region on region.id = named.region_id
      left join place as country on country.id = named.country_id`.execute(trx);
  return namesOf(rows[0]!);
}
