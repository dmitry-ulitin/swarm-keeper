import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Document text, per page (archive roadmap A8b). Text belongs to the bytes, like previews: one
 * row per page of a blob, read from the PDF text layer or by OCR. One `russian` tsvector serves
 * both languages: on PostgreSQL 18 the `russian` configuration stems Latin-script words with
 * `english_stem` (and drops English stop words), and its Snowball stemmer folds `ё` into `е`.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('blob_page_text')
    .addColumn('blob_id', 'uuid', (c) => c.notNull().references('blob.id').onDelete('cascade'))
    .addColumn('family_id', 'uuid', (c) => c.notNull().references('organization.id'))
    .addColumn('page', 'integer', (c) => c.notNull().check(sql`page >= 1`))
    .addColumn('text', 'text', (c) => c.notNull())
    .addColumn('source', 'text', (c) => c.notNull().check(sql`source in ('layer', 'ocr')`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('tsv', sql`tsvector`, (c) =>
      c.generatedAlwaysAs(sql`to_tsvector('russian'::regconfig, text)`).stored(),
    )
    .addPrimaryKeyConstraint('blob_page_text_pkey', ['blob_id', 'page'])
    .execute();
  await sql`select enable_family_rls('blob_page_text')`.execute(db);
  await sql`create index blob_page_text_tsv_idx on blob_page_text using gin (tsv)`.execute(db);

  // Null: nobody asked for this blob's text (not a document, or before A8b).
  await sql`alter table blob
    add column text_status text check (text_status in ('pending', 'ready', 'failed')),
    add column text_error text,
    add column text_pages integer,
    add column text_requested_at timestamptz`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`alter table blob
    drop column text_status,
    drop column text_error,
    drop column text_pages,
    drop column text_requested_at`.execute(db);
  await db.schema.dropTable('blob_page_text').execute();
}
