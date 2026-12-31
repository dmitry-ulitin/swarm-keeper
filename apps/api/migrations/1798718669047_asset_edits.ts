import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Corrected pictures (archive roadmap A8c). `blob_id` stays the file the archive shows; while that
 * is a corrected copy, `original_blob_id` is the uploaded file and `edits` what was done to it.
 * `edits_wanted` is what a copy is being made for, `edits_error` why the last one could not be.
 * `picture_version` grows each time another picture is shown, so browsers ask for it anew.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`alter table asset
    add column original_blob_id uuid references blob (id),
    add column edits jsonb,
    add column edits_wanted jsonb,
    add column edits_error text,
    add column picture_version integer not null default 0,
    add constraint asset_edits_with_original
      check ((edits is null) = (original_blob_id is null))`.execute(db);
  await sql`create index asset_family_original_blob_idx on asset (family_id, original_blob_id)
    where original_blob_id is not null`.execute(db);
  // One owner never holds two live assets of the same uploaded file, whatever is shown of it.
  await sql`create unique index asset_owner_upload_live_unique
    on asset (family_id, owner_id, (coalesce(original_blob_id, blob_id)))
    where deleted_at is null`.execute(db);
  await sql`drop index asset_owner_blob_live_unique`.execute(db);
}

/** Corrected pictures are shown as they were uploaded again; their copies stay as unused blobs. */
export async function down(db: Kysely<any>): Promise<void> {
  await sql`update asset set blob_id = original_blob_id where original_blob_id is not null`.execute(
    db,
  );
  await sql`create unique index asset_owner_blob_live_unique on asset (family_id, owner_id, blob_id)
    where deleted_at is null`.execute(db);
  await sql`drop index asset_owner_upload_live_unique`.execute(db);
  await sql`alter table asset
    drop constraint asset_edits_with_original,
    drop column original_blob_id,
    drop column edits,
    drop column edits_wanted,
    drop column edits_error,
    drop column picture_version`.execute(db);
}
