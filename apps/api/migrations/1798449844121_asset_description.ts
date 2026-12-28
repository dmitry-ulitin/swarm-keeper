import { type Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * What people write about a photo or video (archive roadmap A11g). It belongs to the owner's
 * record, not to the bytes; at most 2000 characters, null when there is none.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('asset').addColumn('description', 'text').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('asset').dropColumn('description').execute();
}
