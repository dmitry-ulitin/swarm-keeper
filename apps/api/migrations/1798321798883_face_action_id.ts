import type { Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The last answer that changed a face and was not taken back: Undo leaves alone a face somebody
 * answered about since, even when it looks as its own answer left it. No foreign key: the rows of
 * `face_action` go after a day, or when undone, and a face that names a gone one still says that
 * no earlier answer is the last.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('face').addColumn('action_id', 'uuid').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('face').dropColumn('action_id').execute();
}
