import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The archive core (archive roadmap A1): upload attempts, file bytes per family (blob), one
 * owner's record of a file (asset) and the activity log (audit_event). Every table is an archive
 * table: family_id plus enable_family_rls right after create table.
 */
export async function up(db: Kysely<any>): Promise<void> {
  const sha256Check = (column: string) => sql`${sql.ref(column)} ~ '^[0-9a-f]{64}$'`;

  await db.schema
    .createTable('blob')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('sha256', 'text', (c) => c.notNull().check(sha256Check('sha256')))
    .addColumn('size', 'bigint', (c) => c.notNull().check(sql`size > 0`))
    .addColumn('mime', 'text', (c) => c.notNull())
    .addColumn('width', 'integer')
    .addColumn('height', 'integer')
    .addColumn('duration_ms', 'integer')
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('blob_family_sha256_unique', ['family_id', 'sha256'])
    .execute();
  await sql`select enable_family_rls('blob')`.execute(db);

  await db.schema
    .createTable('asset')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('owner_id', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('blob_id', 'uuid', (c) => c.notNull().references('blob.id'))
    .addColumn('kind', 'text', (c) =>
      c.notNull().check(sql`kind in ('photo', 'video', 'document')`),
    )
    .addColumn('original_name', 'text', (c) => c.notNull())
    // Capture time as shot (EXIF often has no zone) and the offset in minutes when known.
    .addColumn('taken_at_local', 'timestamp')
    .addColumn('taken_at_offset', 'integer')
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('processing')
        .check(sql`status in ('processing', 'ready', 'failed')`),
    )
    .addColumn('visibility', 'text', (c) =>
      c
        .notNull()
        .defaultTo('family')
        .check(sql`visibility in ('private', 'family')`),
    )
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('deleted_at', 'timestamptz')
    .execute();
  await sql`select enable_family_rls('asset')`.execute(db);
  await db.schema
    .createIndex('asset_family_owner_idx')
    .on('asset')
    .columns(['family_id', 'owner_id'])
    .execute();
  await db.schema
    .createIndex('asset_family_blob_idx')
    .on('asset')
    .columns(['family_id', 'blob_id'])
    .execute();
  // One owner never holds two live assets of the same bytes.
  await db.schema
    .createIndex('asset_owner_blob_live_unique')
    .on('asset')
    .columns(['family_id', 'owner_id', 'blob_id'])
    .unique()
    .where(sql.ref('deleted_at'), 'is', null)
    .execute();

  await db.schema
    .createTable('upload')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('owner_id', 'uuid', (c) => c.notNull().references('user.id').onDelete('cascade'))
    // Reserved at init: the object goes straight to the blob key with this id.
    .addColumn('blob_id', 'uuid', (c) => c.notNull())
    .addColumn('size', 'bigint', (c) => c.notNull().check(sql`size > 0`))
    .addColumn('mime', 'text', (c) => c.notNull())
    .addColumn('claimed_sha256', 'text', (c) => c.notNull().check(sha256Check('claimed_sha256')))
    .addColumn('original_name', 'text', (c) => c.notNull())
    .addColumn('multipart_upload_id', 'text')
    .addColumn('part_size', 'bigint', (c) => c.notNull())
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('pending')
        .check(sql`status in ('pending', 'verifying', 'done', 'failed')`),
    )
    .addColumn('error_code', 'text')
    .addColumn('asset_id', 'uuid', (c) => c.references('asset.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('last_activity_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('upload')`.execute(db);
  await db.schema
    .createIndex('upload_family_status_activity_idx')
    .on('upload')
    .columns(['family_id', 'status', 'last_activity_at'])
    .execute();

  await db.schema
    .createTable('audit_event')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('actor_id', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('target_type', 'text', (c) => c.notNull())
    .addColumn('target_id', 'uuid')
    .addColumn('params', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('audit_event')`.execute(db);
  await db.schema
    .createIndex('audit_event_family_at_idx')
    .on('audit_event')
    .columns(['family_id', 'at'])
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('audit_event').ifExists().execute();
  await db.schema.dropTable('upload').ifExists().execute();
  await db.schema.dropTable('asset').ifExists().execute();
  await db.schema.dropTable('blob').ifExists().execute();
}
