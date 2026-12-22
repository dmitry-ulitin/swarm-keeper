import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Archive exports (archive roadmap A10b): everything of one's own (`mine`), the family's archive
 * (`family`), or the private files of someone who left (`departed`). They come in parts, each a
 * ZIP of its own; which files go where, and under what name, is fixed when the export is asked
 * for. A person has one of them being prepared at a time in a family.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`alter table export drop constraint export_kind_check`.execute(db);
  await sql`alter table export add constraint export_kind_check
    check (kind in ('selection', 'album', 'mine', 'family', 'departed'))`.execute(db);
  await sql`create unique index export_one_archive_idx on export (family_id, user_id)
    where kind in ('mine', 'family', 'departed') and status in ('queued', 'building')`.execute(db);

  await db.schema
    .createTable('export_part')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('export_id', 'uuid', (c) => c.notNull().references('export.id').onDelete('cascade'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('asset_ids', sql`uuid[]`, (c) => c.notNull())
    .addColumn('entry_names', sql`text[]`, (c) => c.notNull())
    .addColumn('bytes', 'bigint', (c) => c.notNull())
    .addColumn('size', 'bigint')
    .addColumn('skipped', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('queued')
        .check(sql`status in ('queued', 'building', 'ready')`),
    )
    .addColumn('storage_key', 'text')
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('export_part_export_number_key', ['export_id', 'number'])
    .execute();
  await sql`select enable_family_rls('export_part')`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('export_part').execute();
  await sql`drop index export_one_archive_idx`.execute(db);
  // Row security is forced on the owner too: held back, the delete would leave the rows in place.
  await sql`alter table export no force row level security`.execute(db);
  await sql`delete from export where kind in ('mine', 'family', 'departed')`.execute(db);
  await sql`alter table export force row level security`.execute(db);
  await sql`alter table export drop constraint export_kind_check`.execute(db);
  await sql`alter table export add constraint export_kind_check
    check (kind in ('selection', 'album'))`.execute(db);
}
