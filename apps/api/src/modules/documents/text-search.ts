import { type RawBuilder, type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import { searchWords } from '../assets/index.js';

/** Markers around matched words in a `ts_headline` fragment; stripped before it is answered. */
const START = '\u0002';
const STOP = '\u0003';
/** Put after `.`, `-` or `/` between digits by `page_search_text` (the migration), for the parser. */
const SPLIT = '\u200b';
const HEADLINE_OPTIONS = `StartSel="${START}", StopSel="${STOP}", MaxWords=30, MinWords=15, MaxFragments=1`;

/** Where the words of a query were found in a document's text. */
export interface DocumentMatch {
  page: number;
  morePages: number;
  text: string;
  highlights: [number, number][];
}

/**
 * A fragment with its markers (and the zero-width spaces of `page_search_text`) stripped, and the
 * marked ranges (UTF-16 offsets, end exclusive).
 */
export function highlightRanges(marked: string): Pick<DocumentMatch, 'text' | 'highlights'> {
  let text = '';
  let start: number | null = null;
  const highlights: [number, number][] = [];
  for (const ch of marked) {
    if (ch === START) {
      start = text.length;
    } else if (ch === STOP) {
      if (start !== null) highlights.push([start, text.length]);
      start = null;
    } else if (ch !== SPLIT) {
      text += ch;
    }
  }
  return { text, highlights };
}

/**
 * A search ready to run: the words the text search keeps (stop words such as `в`, `о`, `the`
 * give it nothing to match, so they are dropped from the whole query), one `tsquery` text per
 * word (the last one a prefix) and one matching any of them. A query of stop words only
 * (`will`, `она`) searches titles, tags and people alone: no `queries`, `any` null. Null when
 * the query holds no word.
 */
export interface TextSearch {
  words: string[];
  queries: string[];
  any: string | null;
}

export async function textSearch(trx: Transaction<DB>, q: string): Promise<TextSearch | null> {
  const asked = searchWords(q);
  if (asked.length === 0) return null;
  const kept = await sql<{ w: string }>`select w from unnest(${asked}::text[])
    with ordinality as t(w, i)
    where numnode(to_tsquery('russian', w)) > 0 order by i`.execute(trx);
  const words = kept.rows.map((r) => r.w);
  if (words.length === 0) return { words: asked, queries: [], any: null };
  const queries = words.map((w, i) => (i === words.length - 1 ? `${w}:*` : w));
  return { words, queries, any: queries.join(' | ') };
}

const tsquery = (text: string) => sql`to_tsquery('russian', ${text})`;

/** The word in the document's title, a tag or a person's name, as a substring (`ё` as `е`). */
export function metadataHas(word: string): RawBuilder<boolean> {
  const like = `%${word}%`;
  return sql<boolean>`(translate(lower(document_meta.title), 'ё', 'е') like ${like}
    or exists (select 1 from asset_tag at
      where at.asset_id = asset.id and translate(lower(at.name), 'ё', 'е') like ${like})
    or exists (select 1 from asset_person ap join person p on p.id = ap.person_id
      where ap.asset_id = asset.id and translate(lower(p.name), 'ё', 'е') like ${like}))`;
}

/**
 * A page of the document's text matches the `tsquery`: a page of its file or, of a document made
 * of pages (A8d), the file of one of them. Two `exists`, so that each can go by the text's index.
 */
export function textHas(query: string): RawBuilder<boolean> {
  return sql<boolean>`((asset.pages_version is null and exists (select 1 from blob_page_text t
      where t.blob_id = asset.blob_id and t.tsv @@ ${tsquery(query)}))
    or exists (select 1 from asset page join blob_page_text t on t.blob_id = page.blob_id
      where page.page_of = asset.id and t.tsv @@ ${tsquery(query)}))`;
}

/**
 * The text of the document's pages under its own page numbers. A document made of pages has the
 * text of each one's file, never that of its PDF.
 */
const pagesOfText = sql`(
  select t.page, t.blob_id, t.page as text_page, t.tsv from blob_page_text t
    where t.blob_id = asset.blob_id and asset.pages_version is null
  union all
  select page.page_number, t.blob_id, t.page, t.tsv
    from asset page join blob_page_text t on t.blob_id = page.blob_id
    where page.page_of = asset.id)`;

/** Every word in the title, tags or people. */
export function metadataHasAll(search: TextSearch): RawBuilder<boolean> {
  return sql<boolean>`(${sql.join(search.words.map(metadataHas), sql` and `)})`;
}

/** Every word somewhere: in the title, tags or people, or on any page. */
export function documentHasAll(search: TextSearch): RawBuilder<boolean> {
  return sql<boolean>`(${sql.join(
    search.words.map((w, i) => {
      const query = search.queries[i];
      return query === undefined ? metadataHas(w) : sql`(${metadataHas(w)} or ${textHas(query)})`;
    }),
    sql` and `,
  )})`;
}

/**
 * The best page (most words, then rank, then the first) as `best`: its `page` in the document, the
 * file and page its text is on (`blob_id`, `text_page`), its `rank`, and how many other pages match
 * any word (`more_pages`). For a lateral join on `asset`.
 */
export function bestPage(search: TextSearch): RawBuilder<unknown> {
  if (search.any === null) {
    return sql`lateral (select null::int as page, null::uuid as blob_id, null::int as text_page,
      null::real as rank, null::int as more_pages where false)`;
  }
  const any = tsquery(search.any);
  const hits = sql.join(
    search.queries.map((q) => sql`(t.tsv @@ ${tsquery(q)})::int`),
    sql` + `,
  );
  return sql`lateral (select t.page, t.blob_id, t.text_page, ts_rank(t.tsv, ${any}) as rank,
      count(*) over ()::int - 1 as more_pages
    from ${pagesOfText} t
    where t.tsv @@ ${any}
    order by ${hits} desc, rank desc, t.page
    limit 1)`;
}

/** The highlighted fragment of each `(blob, page)`, keyed `blobId:page`. */
export async function fragments(
  trx: Transaction<DB>,
  search: TextSearch,
  pages: { blobId: string; page: number }[],
): Promise<Map<string, Pick<DocumentMatch, 'text' | 'highlights'>>> {
  if (pages.length === 0 || search.any === null) return new Map();
  const rows = await sql<{ blobId: string; page: number; marked: string }>`
    select t.blob_id as "blobId", t.page,
      ts_headline('russian', page_search_text(t.text), ${tsquery(search.any)},
        ${HEADLINE_OPTIONS}) as marked
    from blob_page_text t
    join unnest(${pages.map((p) => p.blobId)}::uuid[], ${pages.map((p) => p.page)}::int[])
      as x(blob_id, page) on x.blob_id = t.blob_id and x.page = t.page`.execute(trx);
  return new Map(rows.rows.map((r) => [`${r.blobId}:${r.page}`, highlightRanges(r.marked)]));
}
