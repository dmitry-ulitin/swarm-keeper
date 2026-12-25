import type { Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * A personal archive (archive roadmap A12): when somebody joins a family of one, the member who
 * was alone is marked with that moment, until they have read who has joined.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('member').addColumn('alone_until', 'timestamptz').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('member').dropColumn('alone_until').execute();
}
