import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * ZIP downloads (archive roadmap A10a). An export is its requester's alone, whatever their role:
 * the routes filter on `user_id` on top of the family policy. `asset_ids` are fixed when it is
 * asked for and checked again when the worker builds it; `storage_key` names the ZIP once the
 * build has started.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('export')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('user.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('selection', 'album')`))
    .addColumn('album_id', 'uuid', (c) => c.references('album.id').onDelete('set null'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('format', 'text', (c) => c.notNull().check(sql`format in ('original', 'jpeg')`))
    .addColumn('asset_ids', sql`uuid[]`, (c) => c.notNull())
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('queued')
        .check(sql`status in ('queued', 'building', 'ready', 'failed', 'cancelled')`),
    )
    .addColumn('done', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('total', 'integer', (c) => c.notNull())
    .addColumn('skipped', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('kept_original', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('bytes', 'bigint', (c) => c.notNull())
    .addColumn('size', 'bigint')
    .addColumn('storage_key', 'text')
    .addColumn('error', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ready_at', 'timestamptz')
    .addColumn('expires_at', 'timestamptz')
    .execute();
  await sql`select enable_family_rls('export')`.execute(db);
  await sql`create index export_family_user_created_idx
    on export (family_id, user_id, created_at desc, id desc)`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('export').execute();
}
