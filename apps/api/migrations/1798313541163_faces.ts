import { type ColumnDefinitionBuilder, type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

const id = (c: ColumnDefinitionBuilder) => c.primaryKey().defaultTo(sql`uuidv7()`);
const family = (c: ColumnDefinitionBuilder) => c.notNull().references('organization.id');
const now = (c: ColumnDefinitionBuilder) => c.notNull().defaultTo(sql`now()`);
/** A vector: 512 little-endian float32, of unit length. */
const vector = (c: ColumnDefinitionBuilder) => c.notNull().check(sql`octet_length(vector) = 2048`);
/** A place on the upright picture, in fractions of its sides. */
const start = (column: string) => (c: ColumnDefinitionBuilder) =>
  c.notNull().check(sql`${sql.ref(column)} between 0 and 1`);
const side = (column: string) => (c: ColumnDefinitionBuilder) =>
  c.notNull().check(sql`${sql.ref(column)} > 0 and ${sql.ref(column)} <= 1`);

/**
 * Faces on photos (archive roadmap A15), in two layers. What the bytes say is `blob_face`: where
 * the faces are and the vectors they are compared by; derived, found again when the model
 * changes. What people decided is `face`, per asset, so that one owner's marks never show on
 * another's copy of the same file; it keeps its place on the photo, by which faces found again
 * are matched to it. `face_group` and `face_prototype` hold averages the nameless are compared
 * with: `owner_id` null is the family's layer, otherwise that owner's private photos.
 */
export async function up(db: Kysely<any>): Promise<void> {
  // Null: nobody asked to look for faces (not a photo, or before A15). `faces_model` is the model
  // that looked last, whether it managed to or not.
  await sql`alter table blob
    add column faces_status text check (faces_status in ('pending', 'ready', 'failed')),
    add column faces_error text,
    add column faces_model text,
    add column faces_requested_at timestamptz`.execute(db);

  await db.schema
    .createTable('blob_face')
    .addColumn('id', 'uuid', id)
    .addColumn('family_id', 'uuid', family)
    .addColumn('blob_id', 'uuid', (c) => c.notNull().references('blob.id').onDelete('cascade'))
    .addColumn('x', 'real', start('x'))
    .addColumn('y', 'real', start('y'))
    .addColumn('w', 'real', side('w'))
    .addColumn('h', 'real', side('h'))
    .addColumn('score', 'real', (c) => c.notNull())
    .addColumn('vector', 'bytea', vector)
    .addColumn('model', 'text', (c) => c.notNull())
    .addColumn('picture_key', 'text', (c) => c.notNull())
    .execute();
  await sql`select enable_family_rls('blob_face')`.execute(db);
  await db.schema.createIndex('blob_face_blob_idx').on('blob_face').column('blob_id').execute();

  await db.schema
    .createTable('face_group')
    .addColumn('id', 'uuid', id)
    .addColumn('family_id', 'uuid', family)
    .addColumn('owner_id', 'uuid', (c) => c.references('user.id').onDelete('cascade'))
    .addColumn('vector', 'bytea', vector)
    .addColumn('size', 'integer', (c) => c.notNull())
    .addColumn('model', 'text', (c) => c.notNull())
    .addColumn('stale', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
  await sql`select enable_family_rls('face_group')`.execute(db);
  await db.schema
    .createIndex('face_group_family_idx')
    .on('face_group')
    .column('family_id')
    .execute();

  await db.schema
    .createTable('face_prototype')
    .addColumn('id', 'uuid', id)
    .addColumn('family_id', 'uuid', family)
    .addColumn('person_id', 'uuid', (c) => c.notNull().references('person.id').onDelete('cascade'))
    .addColumn('owner_id', 'uuid', (c) => c.references('user.id').onDelete('cascade'))
    .addColumn('vector', 'bytea', vector)
    .addColumn('size', 'integer', (c) => c.notNull())
    .addColumn('model', 'text', (c) => c.notNull())
    .execute();
  await sql`select enable_family_rls('face_prototype')`.execute(db);
  await db.schema
    .createIndex('face_prototype_person_idx')
    .on('face_prototype')
    .column('person_id')
    .execute();

  await db.schema
    .createTable('face')
    .addColumn('id', 'uuid', id)
    .addColumn('family_id', 'uuid', family)
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('asset.id').onDelete('cascade'))
    // Null: drawn by hand, or no longer found by the current model.
    .addColumn('blob_face_id', 'uuid', (c) => c.references('blob_face.id').onDelete('set null'))
    .addColumn('x', 'real', start('x'))
    .addColumn('y', 'real', start('y'))
    .addColumn('w', 'real', side('w'))
    .addColumn('h', 'real', side('h'))
    .addColumn('source', 'text', (c) => c.notNull().check(sql`source in ('found', 'drawn')`))
    .addColumn('state', 'text', (c) =>
      c
        .notNull()
        .defaultTo('open')
        .check(sql`state in ('open', 'named', 'deleted')`),
    )
    .addColumn('person_id', 'uuid', (c) => c.references('person.id').onDelete('set null'))
    .addColumn('group_id', 'uuid', (c) => c.references('face_group.id').onDelete('set null'))
    .addColumn('suggested_id', 'uuid', (c) => c.references('person.id').onDelete('set null'))
    .addColumn('similarity', 'real')
    // Null on an open face: it waits for the grouping job.
    .addColumn('placed_at', 'timestamptz')
    // Of a drawn face; a found one's picture is its blob_face's.
    .addColumn('picture_key', 'text')
    .addColumn('created_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('named_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', now)
    .addColumn('updated_at', 'timestamptz', now)
    .addUniqueConstraint('face_asset_blob_face_key', ['asset_id', 'blob_face_id'])
    .execute();
  await sql`select enable_family_rls('face')`.execute(db);
  await db.schema
    .createIndex('face_family_state_group_idx')
    .on('face')
    .columns(['family_id', 'state', 'group_id'])
    .execute();
  await db.schema
    .createIndex('face_family_state_suggested_idx')
    .on('face')
    .columns(['family_id', 'state', 'suggested_id'])
    .execute();
  await db.schema.createIndex('face_person_idx').on('face').column('person_id').execute();
  await sql`create index face_waiting_idx on face (family_id, id)
    where placed_at is null and state = 'open'`.execute(db);
  // These two serve the foreign keys: every blob_face or group deleted looks for its faces.
  await db.schema.createIndex('face_blob_face_idx').on('face').column('blob_face_id').execute();
  await db.schema.createIndex('face_group_idx').on('face').column('group_id').execute();

  // "This is not them": the person is never suggested for the face again.
  await db.schema
    .createTable('face_refusal')
    .addColumn('family_id', 'uuid', family)
    .addColumn('face_id', 'uuid', (c) => c.notNull().references('face.id').onDelete('cascade'))
    .addColumn('person_id', 'uuid', (c) => c.notNull().references('person.id').onDelete('cascade'))
    .addPrimaryKeyConstraint('face_refusal_pkey', ['face_id', 'person_id'])
    .execute();
  await sql`select enable_family_rls('face_refusal')`.execute(db);
  await db.schema
    .createIndex('face_refusal_person_idx')
    .on('face_refusal')
    .column('person_id')
    .execute();

  // A working table for Undo: how the faces were before an answer. Kept for a day.
  await db.schema
    .createTable('face_action')
    .addColumn('id', 'uuid', id)
    .addColumn('family_id', 'uuid', family)
    .addColumn('actor_id', 'uuid', (c) => c.notNull().references('user.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) =>
      c.notNull().check(sql`kind in ('name', 'refuse', 'delete', 'mark')`),
    )
    .addColumn('person_id', 'uuid', (c) => c.references('person.id').onDelete('set null'))
    .addColumn('created_person', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('before', 'jsonb', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', now)
    .execute();
  await sql`select enable_family_rls('face_action')`.execute(db);
  await db.schema
    .createIndex('face_action_family_created_idx')
    .on('face_action')
    .columns(['family_id', 'created_at'])
    .execute();

  // The face chosen for the card, and whether the person's averages wait to be made again.
  await db.schema
    .alterTable('person')
    .addColumn('face_id', 'uuid', (c) => c.references('face.id').onDelete('set null'))
    .addColumn('faces_stale', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
  await db.schema.createIndex('person_face_idx').on('person').column('face_id').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('person').dropColumn('face_id').dropColumn('faces_stale').execute();
  for (const table of [
    'face_action',
    'face_refusal',
    'face',
    'face_prototype',
    'face_group',
    'blob_face',
  ]) {
    await db.schema.dropTable(table).execute();
  }
  await sql`alter table blob
    drop column faces_status,
    drop column faces_error,
    drop column faces_model,
    drop column faces_requested_at`.execute(db);
}
