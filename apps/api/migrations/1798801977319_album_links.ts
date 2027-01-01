import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Albums for friends by a link (archive roadmap A16). An album has at most one link, and its
 * `secret` is all a friend holds: `album_link_by_secret` shows the link's row, for reading only, to
 * a transaction that knows that exact secret (`app.link_secret`), so the family can be found before
 * any family work. `album_link_zip` is the one ZIP of the album that friends share; `files` are
 * `<assetId>:<blobId>` in the album's order, and one link has at most one ZIP being made.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('album_link')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('album_id', 'uuid', (c) =>
      c.notNull().unique().references('album.id').onDelete('cascade'),
    )
    .addColumn('secret', 'text', (c) => c.notNull().unique())
    .addColumn('opened_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('opened_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('album_link')`.execute(db);
  await sql`create policy album_link_by_secret on album_link for select
    using (secret = nullif(current_setting('app.link_secret', true), ''))`.execute(db);

  await db.schema
    .createTable('album_link_zip')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('link_id', 'uuid', (c) =>
      c.notNull().references('album_link.id').onDelete('cascade'),
    )
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('files', sql`text[]`, (c) => c.notNull())
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('queued')
        .check(sql`status in ('queued', 'building', 'ready', 'failed', 'outdated')`),
    )
    .addColumn('done', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('total', 'integer', (c) => c.notNull())
    .addColumn('skipped', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('bytes', 'bigint', (c) => c.notNull())
    .addColumn('size', 'bigint')
    .addColumn('storage_key', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ready_at', 'timestamptz')
    .addColumn('expires_at', 'timestamptz')
    .execute();
  await sql`select enable_family_rls('album_link_zip')`.execute(db);
  await db.schema
    .createIndex('album_link_zip_link_idx')
    .on('album_link_zip')
    .column('link_id')
    .execute();
  await sql`create unique index album_link_zip_one_making_idx on album_link_zip (link_id)
    where status in ('queued', 'building')`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('album_link_zip').execute();
  await db.schema.dropTable('album_link').execute();
}
