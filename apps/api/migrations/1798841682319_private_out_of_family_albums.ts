import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

const TABLES = ['album', 'album_asset', 'asset', 'tombstone'];

/**
 * A family album holds only what the whole family sees (archive roadmap A17). Until now a private
 * photo could be in one, seen there by its owner alone; such photos leave it.
 */
export async function up(db: Kysely<any>): Promise<void> {
  // The schema owner may be a plain role: forced row security would hide every family's rows.
  for (const table of TABLES) {
    await sql.raw(`alter table ${table} no force row level security`).execute(db);
  }
  await sql`
    with gone as (
      delete from album_asset using album, asset
      where album.id = album_asset.album_id and asset.id = album_asset.asset_id
        and album.visibility = 'family' and asset.visibility = 'private'
      returning album_asset.id, album_asset.family_id, album_asset.album_id, album_asset.asset_id
    ), told as (
      insert into tombstone (family_id, entity_type, entity_id)
      select family_id, 'album_asset', id from gone
    )
    update album
    set updated_at = now(),
      cover_asset_id = case
        when cover_asset_id in (select asset_id from gone where gone.album_id = album.id) then null
        else cover_asset_id
      end
    where id in (select album_id from gone)`.execute(db);
  for (const table of TABLES) {
    await sql.raw(`alter table ${table} force row level security`).execute(db);
  }
}

/** Nothing tells which photos had been there. */
export async function down(): Promise<void> {}
