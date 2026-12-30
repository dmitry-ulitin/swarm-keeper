import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Places given by hand (archive roadmap A11i). A row here counts instead of all that `photo_meta`
 * says about the place of the asset's file; without one the file's counts. The columns are those
 * of `photo_meta` (A11h), but the coordinates are always a place. `place.population` puts the
 * larger of several towns of one name first; it is 0 until the list is loaded again
 * (`pnpm places:load`).
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`create table asset_place (
    asset_id uuid primary key references asset (id) on delete cascade,
    family_id uuid not null references organization (id),
    latitude double precision not null,
    longitude double precision not null,
    x24 integer not null generated always as
      (least(floor((longitude + 180) / 360 * 16777216), 16777215)::integer) stored,
    y24 integer not null generated always as (least(greatest(floor(
      (0.5 - ln(tan(pi() / 4 + radians(least(greatest(latitude, -85.0511), 85.0511)) / 2))
        / (2 * pi())) * 16777216), 0), 16777215)::integer) stored,
    town_id integer,
    region_id integer,
    country_id integer,
    places_version text,
    updated_at timestamptz not null default now(),
    constraint asset_place_somewhere check (latitude between -90 and 90
      and longitude between -180 and 180 and not (latitude = 0 and longitude = 0))
  )`.execute(db);
  await sql`select enable_family_rls('asset_place')`.execute(db);
  await sql`create index asset_place_cell_idx on asset_place (family_id, x24, y24)`.execute(db);
  await sql`alter table place add column population integer not null default 0`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`alter table place drop column population`.execute(db);
  await sql`drop table asset_place`.execute(db);
}
