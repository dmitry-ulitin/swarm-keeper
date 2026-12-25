import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Favorites (archive roadmap A11d): each member's own stars. Taking a star off keeps the row with
 * `marked` false, so that a synced device learns of it without a tombstone the family would see.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('favorite')
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('user_id', 'uuid', (c) => c.notNull().references('user.id').onDelete('cascade'))
    .addColumn('asset_id', 'uuid', (c) => c.notNull().references('asset.id').onDelete('cascade'))
    .addColumn('marked', 'boolean', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('favorite_pkey', ['user_id', 'asset_id'])
    .execute();
  await sql`select enable_family_rls('favorite')`.execute(db);
  await db.schema.createIndex('favorite_asset_idx').on('favorite').column('asset_id').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('favorite').execute();
}
