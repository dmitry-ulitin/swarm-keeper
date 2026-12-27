import type { Kysely } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * The person's averages are new, and the faces placed before are still to be compared with them.
 * Making averages and comparing are transactions of their own, so that nobody waits for the
 * comparison; this is what a run stopped in between leaves for the next one. A new id each time the
 * averages are made: whoever began comparing with former ones sees that they are former.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('person').addColumn('faces_compare', 'uuid').execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('person').dropColumn('faces_compare').execute();
}
