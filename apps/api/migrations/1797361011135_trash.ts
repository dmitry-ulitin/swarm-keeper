import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The trash (archive roadmap A6a). An asset in the trash records who moved it there; a permanent
 * delete leaves a tombstone for sync, and the storage keys it frees wait in orphan_object until
 * their objects are deleted (a failed delete is retried by the nightly purge).
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('asset')
    .addColumn('deleted_by', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .execute();
  await db.schema
    .createIndex('asset_family_deleted_idx')
    .on('asset')
    .columns(['family_id', 'deleted_at'])
    .where(sql.ref('deleted_at'), 'is not', null)
    .execute();

  await db.schema
    .createTable('tombstone')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('entity_type', 'text', (c) => c.notNull().check(sql`entity_type in ('asset')`))
    .addColumn('entity_id', 'uuid', (c) => c.notNull())
    .addColumn('deleted_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('tombstone')`.execute(db);
  await db.schema
    .createIndex('tombstone_family_deleted_idx')
    .on('tombstone')
    .columns(['family_id', 'deleted_at'])
    .execute();

  await db.schema
    .createTable('orphan_object')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`select enable_family_rls('orphan_object')`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('orphan_object').execute();
  await db.schema.dropTable('tombstone').execute();
  await db.schema.dropIndex('asset_family_deleted_idx').execute();
  await db.schema.alterTable('asset').dropColumn('deleted_by').execute();
}
