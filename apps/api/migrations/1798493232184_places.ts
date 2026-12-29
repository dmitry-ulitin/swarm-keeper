import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/** Coordinates that are a place: broken files say 0, 0, or something out of range. */
const ok = sql.raw(`latitude between -90 and 90 and longitude between -180 and 180
  and not (latitude = 0 and longitude = 0)`);
/** The map (Web Mercator) ends short of the poles. */
const mapped = sql.raw(`least(greatest(latitude, -85.0511), 85.0511)`);

/**
 * Photos on a map, and the names of their places (archive roadmap A11h). `x24` and `y24` are the
 * column and row of a photo in the map's grid of 2^24 cells a side; a coarser grid is a shift to
 * the right. `place` holds the towns, regions and countries of GeoNames, the same for all families
 * (no `family_id`, no RLS), and `place_list` one row that says which list it is. A photo keeps the
 * ids without foreign keys, as the list is replaced whole; `places_version` is the list it was
 * named by, null while nobody looked.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`create table place (
    id integer primary key,
    kind text not null check (kind in ('town', 'region', 'country')),
    name text not null,
    name_en text not null,
    name_ru text not null,
    latitude double precision,
    longitude double precision,
    region_id integer,
    country_id integer,
    search_words tsvector generated always as
      (photo_words(name || ' ' || name_en || ' ' || name_ru)) stored
  )`.execute(db);
  await sql`create table place_list (
    only_one boolean primary key default true check (only_one),
    version text not null,
    loaded_at timestamptz not null default now()
  )`.execute(db);
  // Loaded by the schema owner; the application only reads them.
  await sql`grant select on place, place_list to swarm_keeper_app`.execute(db);
  await sql`alter table photo_meta
    add column x24 integer generated always as (case when ${ok}
      then least(floor((longitude + 180) / 360 * 16777216), 16777215)::integer end) stored,
    add column y24 integer generated always as (case when ${ok}
      then least(greatest(floor(
        (0.5 - ln(tan(pi() / 4 + radians(${mapped}) / 2)) / (2 * pi())) * 16777216
      ), 0), 16777215)::integer end) stored,
    add column town_id integer,
    add column region_id integer,
    add column country_id integer,
    add column places_version text`.execute(db);
  await sql`create index photo_meta_cell_idx on photo_meta (family_id, x24, y24)`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`drop index photo_meta_cell_idx`.execute(db);
  await sql`alter table photo_meta
    drop column x24, drop column y24, drop column town_id, drop column region_id,
    drop column country_id, drop column places_version`.execute(db);
  await sql`drop table place_list, place`.execute(db);
}
