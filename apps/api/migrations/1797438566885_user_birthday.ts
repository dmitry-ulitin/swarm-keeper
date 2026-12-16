import type { Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/** A person's birthday, for their profile: a calendar date with no time zone. */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('user').addColumn('birthday', 'date').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('user').dropColumn('birthday').execute();
}
