import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Albums (archive roadmap A7). An album is the family's or its author's alone; `album_asset`
 * links it to assets, and who added each one. A departed member's private albums are hidden
 * (`hidden_with_member_at`) until they come back or the nightly purge erases them.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('album')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('author_id', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('visibility', 'text', (c) =>
      c.notNull().check(sql`visibility in ('private', 'family')`),
    )
    .addColumn('cover_asset_id', 'uuid', (c) => c.references('asset.id').onDelete('set null'))
    .addColumn('hidden_with_member_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('album')`.execute(db);
  await sql`create index album_family_created_idx on album (family_id, created_at desc, id desc)`.execute(
    db,
  );

  await db.schema
    .createTable('album_asset')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('album_id', 'uuid', (c) => c.notNull().references('album.id').onDelete('cascade'))
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('asset.id').onDelete('cascade'))
    .addColumn('added_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('added_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('album_asset_album_asset_key', ['album_id', 'asset_id'])
    .execute();
  await sql`select enable_family_rls('album_asset')`.execute(db);
  await db.schema
    .createIndex('album_asset_asset_idx')
    .on('album_asset')
    .column('asset_id')
    .execute();

  await sql`alter table tombstone drop constraint tombstone_entity_type_check`.execute(db);
  await sql`alter table tombstone add constraint tombstone_entity_type_check
    check (entity_type in ('asset', 'album', 'album_asset'))`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`delete from tombstone where entity_type in ('album', 'album_asset')`.execute(db);
  await sql`alter table tombstone drop constraint tombstone_entity_type_check`.execute(db);
  await sql`alter table tombstone add constraint tombstone_entity_type_check
    check (entity_type in ('asset'))`.execute(db);
  await db.schema.dropTable('album_asset').execute();
  await db.schema.dropTable('album').execute();
}
