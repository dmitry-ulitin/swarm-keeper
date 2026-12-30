import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { sql } from 'kysely';
import type { Database } from '../../database/index.js';

/** A town, a region or a country of GeoNames, with its id there. */
export interface PlaceRow {
  id: number;
  kind: 'town' | 'region' | 'country';
  /** As the list calls it, mostly the local name; the names below fall back to it. */
  name: string;
  nameEn: string;
  nameRu: string;
  /** Towns only. */
  latitude: number | null;
  longitude: number | null;
  regionId: number | null;
  countryId: number | null;
  /** Of a town; 0: not known. */
  population: number;
}

/**
 * Parts of a town, which would hide the town's own name (Trastevere for Rome): sections of one,
 * and what is gone (abandoned, destroyed, historical).
 */
const NO_TOWNS = new Set(['PPLX', 'PPLQ', 'PPLW', 'PPLH', 'PPLCH']);
const BATCH = 5000;

/**
 * Reads GeoNames' files as `infra/fetch-map.sh` leaves them in `dir`: `towns.txt` (cities500),
 * `regions.txt` (admin1CodesASCII), `countries.txt` (countryInfo) and `names.txt` (the English
 * and Russian lines of alternateNamesV2).
 */
export async function readGeoNames(dir: string): Promise<PlaceRow[]> {
  const names = await readNames(path.join(dir, 'names.txt'));
  const named = (id: number, name: string) => ({
    ...{ id, name },
    // The list's own name is the better one of several English ones: Lazio, not Latium.
    nameEn: names.en.get(id)?.all.has(name) ? name : (names.en.get(id)?.best ?? name),
    nameRu: names.ru.get(id)?.best ?? name,
  });
  const nowhere = { latitude: null, longitude: null, population: 0 };

  const countries = new Map<string, PlaceRow>();
  for await (const f of lines(path.join(dir, 'countries.txt'))) {
    const id = Number(f[16]);
    if (!id) continue;
    const place = { ...named(id, f[4]!), ...nowhere, regionId: null, countryId: null };
    countries.set(f[0]!, { kind: 'country', ...place });
  }
  const countryId = (code: string) => countries.get(code)?.id ?? null;

  const regions = new Map<string, PlaceRow>();
  for await (const f of lines(path.join(dir, 'regions.txt'))) {
    const id = Number(f[3]);
    if (!id) continue;
    const country = countryId(f[0]!.split('.')[0]!);
    const place = { ...named(id, f[1]!), ...nowhere, regionId: null, countryId: country };
    regions.set(f[0]!, { kind: 'region', ...place });
  }

  const towns: PlaceRow[] = [];
  for await (const f of lines(path.join(dir, 'towns.txt'))) {
    if (NO_TOWNS.has(f[7]!)) continue;
    towns.push({
      kind: 'town',
      ...named(Number(f[0]), f[1]!),
      latitude: Number(f[4]),
      longitude: Number(f[5]),
      regionId: regions.get(`${f[8]}.${f[10]}`)?.id ?? null,
      countryId: countryId(f[8]!),
      population: Number(f[14]) || 0,
    });
  }
  return [...countries.values(), ...regions.values(), ...towns];
}

interface NamesOf {
  best: string;
  rank: number;
  all: Set<string>;
}

async function readNames(file: string): Promise<Record<'en' | 'ru', Map<number, NamesOf>>> {
  const names = { en: new Map<number, NamesOf>(), ru: new Map<number, NamesOf>() };
  for await (const f of lines(file)) {
    const [, geonameId, language, name, preferred, short, colloquial, historic] = f;
    if ((language !== 'en' && language !== 'ru') || !name) continue;
    const id = Number(geonameId);
    const rank = historic || colloquial ? 2 : preferred ? 0 : short ? 2 : 1;
    const known = names[language].get(id);
    if (!known) {
      names[language].set(id, { best: name, rank, all: new Set([name]) });
      continue;
    }
    known.all.add(name);
    if (rank < known.rank) Object.assign(known, { best: name, rank });
  }
  return names;
}

/** The fields of a file's lines, but for its comments. */
async function* lines(file: string): AsyncIterable<string[]> {
  for await (const line of createInterface({
    input: createReadStream(file),
    crlfDelay: Infinity,
  })) {
    if (line && !line.startsWith('#')) yield line.split('\t');
  }
}

/**
 * Puts this list in place of the one there is, in one transaction, as the schema owner: the
 * application may only read it, and goes on reading the old one meanwhile. The worker then names
 * all photos again by `version` (PlacesSafetyNet).
 */
export async function loadPlaces(db: Database, rows: PlaceRow[], version: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('placeList').execute();
    await trx.deleteFrom('place').execute();
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      const all = <K extends keyof PlaceRow>(key: K) => batch.map((row) => row[key]);
      await sql`insert into place
          (id, kind, name, name_en, name_ru, latitude, longitude, region_id, country_id,
            population)
        select * from unnest(
          ${all('id')}::int[], ${all('kind')}::text[], ${all('name')}::text[],
          ${all('nameEn')}::text[], ${all('nameRu')}::text[],
          ${all('latitude')}::float8[], ${all('longitude')}::float8[],
          ${all('regionId')}::int[], ${all('countryId')}::int[],
          ${all('population')}::int[])`.execute(trx);
    }
    await trx.insertInto('placeList').values({ version }).execute();
  });
  await sql`analyze place`.execute(db);
}
