import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * People's cards (archive roadmap A13): names, partial dates and a note on `person`, the account
 * it belongs to, its contacts, and the card an invitation was made for. A partial date is text:
 * `1921`, `1921-03`, `1921-03-12`, or `--03-12` for a birthday whose year is not known.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('person')
    .addColumn('surname', 'text')
    .addColumn('first_name', 'text')
    .addColumn('middle_name', 'text')
    .addColumn('birth_surname', 'text')
    .addColumn('birth_date', 'text', (c) =>
      c.check(sql`birth_date ~ '^(\\d{4}(-\\d{2}(-\\d{2})?)?|--\\d{2}-\\d{2})$'`),
    )
    .addColumn('death_date', 'text', (c) =>
      c.check(sql`death_date ~ '^\\d{4}(-\\d{2}(-\\d{2})?)?$'`),
    )
    .addColumn('note', 'text')
    .addColumn('user_id', 'uuid', (c) => c.references('user.id').onDelete('set null'))
    .execute();
  await db.schema
    .alterTable('person')
    .addUniqueConstraint('person_family_user_key', ['family_id', 'user_id'])
    .execute();

  await db.schema
    .createTable('person_contact')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('person_id', 'uuid', (c) => c.notNull().references('person.id').onDelete('cascade'))
    .addColumn('position', 'integer', (c) => c.notNull())
    .addColumn('kind', 'text', (c) =>
      c.notNull().check(sql`kind in ('phone', 'email', 'messenger', 'address', 'link')`),
    )
    .addColumn('type', 'text', (c) => c.check(sql`type in ('mobile', 'home', 'work')`))
    .addColumn('label', 'text')
    .addColumn('value', 'text', (c) => c.notNull())
    .addUniqueConstraint('person_contact_person_position_key', ['person_id', 'position'])
    .addCheckConstraint('person_contact_one_label_check', sql`type is null or label is null`)
    .execute();
  await sql`select enable_family_rls('person_contact')`.execute(db);

  await db.schema
    .alterTable('invitation')
    .addColumn('person_id', 'uuid', (c) => c.references('person.id').onDelete('set null'))
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('invitation').dropColumn('person_id').execute();
  await db.schema.dropTable('person_contact').execute();
  await db.schema.alterTable('person').dropConstraint('person_family_user_key').execute();
  await db.schema
    .alterTable('person')
    .dropColumn('surname')
    .dropColumn('first_name')
    .dropColumn('middle_name')
    .dropColumn('birth_surname')
    .dropColumn('birth_date')
    .dropColumn('death_date')
    .dropColumn('note')
    .dropColumn('user_id')
    .execute();
}
