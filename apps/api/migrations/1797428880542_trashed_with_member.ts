import type { Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Member lifecycle (archive roadmap A6c). A member who leaves or is removed has their private
 * assets moved to the trash, marked so that coming back restores exactly those.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('asset')
    .addColumn('trashed_with_member', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('asset').dropColumn('trashed_with_member').execute();
}
