import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Video playback (archive roadmap A4): a blob may carry a `video_720` rendition, and a video
 * whose rendition could not be made records why, so the viewer offers the original instead and
 * the nightly cleanup does not queue it again. The asset itself stays ready, with its poster.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`alter table blob_derivative drop constraint blob_derivative_kind_check`.execute(db);
  await sql`
    alter table blob_derivative add constraint blob_derivative_kind_check
    check (kind in ('thumb_256', 'thumb_512', 'preview_1440', 'video_720'))`.execute(db);
  await db.schema
    .alterTable('blob')
    .addColumn('video_error', 'text', (c) =>
      c.check(sql`video_error in ('CORRUPT_FILE', 'PROCESSING_FAILED')`),
    )
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('blob').dropColumn('video_error').execute();
  await sql`delete from blob_derivative where kind = 'video_720'`.execute(db);
  await sql`alter table blob_derivative drop constraint blob_derivative_kind_check`.execute(db);
  await sql`
    alter table blob_derivative add constraint blob_derivative_kind_check
    check (kind in ('thumb_256', 'thumb_512', 'preview_1440'))`.execute(db);
}
