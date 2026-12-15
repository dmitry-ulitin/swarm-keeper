import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The timeline's order (archive roadmap A3): the capture time as shot, else the file's own
 * modification date, else the upload time, the last two read at UTC because the server knows no
 * viewer's zone. Truncated to milliseconds, the precision the API's cursor and text carry.
 * The index is partial on what the timeline lists, so pages walk it instead of sorting.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    alter table asset add column sort_at timestamp generated always as (
      date_trunc('milliseconds', coalesce(
        taken_at_local,
        file_modified_at at time zone 'UTC',
        created_at at time zone 'UTC'
      ))
    ) stored`.execute(db);
  await sql`
    create index asset_family_timeline_idx on asset (family_id, sort_at desc, id desc)
    where deleted_at is null and kind in ('photo', 'video')`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropIndex('asset_family_timeline_idx').execute();
  await db.schema.alterTable('asset').dropColumn('sort_at').execute();
}
