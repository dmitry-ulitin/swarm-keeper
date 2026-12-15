import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Worker processing (archive roadmap A2): a blob's processing state, its derivatives (previews)
 * and the metadata read from its bytes, plus the file's own modification date as a fallback for
 * files with no capture time. New tables are archive tables: family_id plus enable_family_rls.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('blob')
    .addColumn('processing_status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('pending')
        .check(sql`processing_status in ('pending', 'ready', 'failed')`),
    )
    .addColumn('processing_error', 'text')
    .execute();

  await db.schema
    .createTable('blob_derivative')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('blob_id', 'uuid', (c) => c.notNull().references('blob.id'))
    .addColumn('kind', 'text', (c) =>
      c.notNull().check(sql`kind in ('thumb_256', 'thumb_512', 'preview_1440')`),
    )
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('mime', 'text', (c) => c.notNull())
    .addColumn('size', 'bigint', (c) => c.notNull())
    .addColumn('width', 'integer', (c) => c.notNull())
    .addColumn('height', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('blob_derivative_blob_kind_unique', ['blob_id', 'kind'])
    .execute();
  await sql`select enable_family_rls('blob_derivative')`.execute(db);
  await db.schema
    .createIndex('blob_derivative_family_idx')
    .on('blob_derivative')
    .column('family_id')
    .execute();

  // One row per processed blob, photo or video: what the bytes say. An owner's edits go on asset.
  await db.schema
    .createTable('photo_meta')
    .addColumn('blob_id', 'uuid', (c) => c.primaryKey().references('blob.id'))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('camera_make', 'text')
    .addColumn('camera_model', 'text')
    .addColumn('lens', 'text')
    .addColumn('latitude', 'double precision')
    .addColumn('longitude', 'double precision')
    .addColumn('altitude', 'double precision')
    .addColumn('orientation', 'smallint')
    .addColumn('taken_at_local', 'timestamp')
    .addColumn('taken_at_offset', 'integer')
    .addColumn('raw', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('photo_meta')`.execute(db);
  await db.schema
    .createIndex('photo_meta_family_idx')
    .on('photo_meta')
    .column('family_id')
    .execute();

  await db.schema.alterTable('upload').addColumn('file_modified_at', 'timestamptz').execute();
  await db.schema.alterTable('asset').addColumn('file_modified_at', 'timestamptz').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('asset').dropColumn('file_modified_at').execute();
  await db.schema.alterTable('upload').dropColumn('file_modified_at').execute();
  await db.schema.dropTable('photo_meta').ifExists().execute();
  await db.schema.dropTable('blob_derivative').ifExists().execute();
  await db.schema
    .alterTable('blob')
    .dropColumn('processing_error')
    .dropColumn('processing_status')
    .execute();
}
