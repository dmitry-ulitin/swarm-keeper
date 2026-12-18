import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Documents, people and tags (archive roadmap A8a). A document is an asset of kind `document`
 * with a `document_meta` row; tags and people link to any asset. Uploads remember the kind they
 * were made with, and blobs their page count (PDFs).
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('person')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('created_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('person')`.execute(db);
  await sql`create index person_family_name_idx on person (family_id, lower(name))`.execute(db);

  await db.schema
    .createTable('tag')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('tag')`.execute(db);
  await sql`create unique index tag_family_name_key on tag (family_id, lower(name))`.execute(db);

  await db.schema
    .createTable('asset_tag')
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('asset.id').onDelete('cascade'))
    .addColumn('tag_id', 'uuid', (c) => c.notNull().references('tag.id').onDelete('cascade'))
    // The spelling this link was given. `tag` only groups names by lower(name): showing its
    // first spelling would tell one member how another typed a tag on a private document.
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('asset_tag_pkey', ['asset_id', 'tag_id'])
    .execute();
  await sql`select enable_family_rls('asset_tag')`.execute(db);
  await db.schema.createIndex('asset_tag_tag_idx').on('asset_tag').column('tag_id').execute();

  await db.schema
    .createTable('asset_person')
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('asset.id').onDelete('cascade'))
    .addColumn('person_id', 'uuid', (c) => c.notNull().references('person.id').onDelete('cascade'))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('asset_person_pkey', ['asset_id', 'person_id'])
    .execute();
  await sql`select enable_family_rls('asset_person')`.execute(db);
  await db.schema
    .createIndex('asset_person_person_idx')
    .on('asset_person')
    .column('person_id')
    .execute();

  await db.schema
    .createTable('document_meta')
    .addColumn('asset_id', 'uuid', (c) => c.primaryKey().references('asset.id').onDelete('cascade'))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('document_date', 'date')
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('document_meta')`.execute(db);

  // Null on uploads made before documents: their kind follows the MIME type.
  await sql`alter table upload add column kind text
    check (kind in ('photo', 'video', 'document'))`.execute(db);
  await sql`alter table blob add column page_count integer`.execute(db);
  await sql`create index asset_family_documents_idx on asset (family_id, created_at desc, id desc)
    where kind = 'document' and deleted_at is null`.execute(db);

  await sql`alter table tombstone drop constraint tombstone_entity_type_check`.execute(db);
  await sql`alter table tombstone add constraint tombstone_entity_type_check
    check (entity_type in ('asset', 'album', 'album_asset', 'person'))`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`delete from tombstone where entity_type = 'person'`.execute(db);
  await sql`alter table tombstone drop constraint tombstone_entity_type_check`.execute(db);
  await sql`alter table tombstone add constraint tombstone_entity_type_check
    check (entity_type in ('asset', 'album', 'album_asset'))`.execute(db);
  await sql`drop index asset_family_documents_idx`.execute(db);
  await sql`alter table blob drop column page_count`.execute(db);
  await sql`alter table upload drop column kind`.execute(db);
  await db.schema.dropTable('document_meta').execute();
  await db.schema.dropTable('asset_person').execute();
  await db.schema.dropTable('asset_tag').execute();
  await db.schema.dropTable('tag').execute();
  await db.schema.dropTable('person').execute();
}
