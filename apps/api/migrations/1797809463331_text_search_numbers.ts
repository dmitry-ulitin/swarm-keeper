import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Dates and numbers in document text become searchable by their parts (A8b). PostgreSQL's
 * parser keeps `12.03.1985` as one word and reads `45-06` as `45` and `-06`, while a search
 * splits a query on punctuation: `page_search_text` puts a zero-width space after a `.`, `-` or
 * `/` between two digits, so the parser sees `12`, `03`, `1985`, `45`, `06`. The text shown is
 * unchanged; `ts_headline` runs on the same function, and the API drops the zero-width spaces.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`create function page_search_text(text) returns text
    language sql immutable parallel safe strict
    return regexp_replace($1, '([0-9][.\\-/])(?=[0-9])', '\\1' || chr(8203), 'g')`.execute(db);
  await sql`alter table blob_page_text alter column tsv
    set expression as (to_tsvector('russian'::regconfig, page_search_text(text)))`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`alter table blob_page_text alter column tsv
    set expression as (to_tsvector('russian'::regconfig, text))`.execute(db);
  await sql`drop function page_search_text(text)`.execute(db);
}
