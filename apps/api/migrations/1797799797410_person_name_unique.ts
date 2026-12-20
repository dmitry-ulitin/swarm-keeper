import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * A family's people have unique names in any case (namesakes): two people the family cannot
 * tell apart must never exist. Namesakes differ by spelling (a patronymic, a year).
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`drop index person_family_name_idx`.execute(db);
  await sql`create unique index person_family_name_key on person (family_id, lower(name))`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`drop index person_family_name_key`.execute(db);
  await sql`create index person_family_name_idx on person (family_id, lower(name))`.execute(db);
}
