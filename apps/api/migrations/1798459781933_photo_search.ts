import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/** Letters and digits alone, lower-cased, `ё` as `е`; `й` typed on a Mac may be two characters. */
const plain = sql.raw(
  `regexp_replace(translate(lower(normalize($1, NFC)), 'ё', 'е'), '[^[:alnum:]]+', ' ', 'g')`,
);

/**
 * Photos are found by words (archive roadmap A11e). `photo_words` keeps a text's words twice: by
 * their stems, so that a word is found in its other forms (the `russian` configuration stems
 * English too), and as written, so that it is found by its beginning. Descriptions are kept that
 * way, since there may be tens of thousands; tags and album titles are few and are read as they go.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`create function photo_words(text) returns tsvector
    language sql immutable parallel safe strict
    return to_tsvector('russian'::regconfig, ${plain})
      || to_tsvector('simple'::regconfig, ${plain})`.execute(db);
  await sql`alter table asset add column search_words tsvector
    generated always as (photo_words(description)) stored`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('asset').dropColumn('search_words').execute();
  await sql`drop function photo_words(text)`.execute(db);
}
