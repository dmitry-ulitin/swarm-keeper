import { type RawBuilder, type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { asFileSays } from './asset-place.js';
import { visibleAlbums } from './visible-albums.js';

/** A word of a search, and whom and what of the family it names (ids). */
export interface WordHits {
  word: string;
  people: string[];
  tags: string[];
  albums: string[];
  /** Towns, regions and countries (GeoNames ids). */
  places: number[];
}

/** What a person's card says they are called. */
export interface PersonNames {
  id: string;
  name: string;
  surname: string | null;
  firstName: string | null;
  middleName: string | null;
  birthSurname: string | null;
}

const namesOf = (person: PersonNames): string[] =>
  [person.name, person.surname, person.firstName, person.middleName, person.birthSurname]
    .join(' ')
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The people a word names: those called exactly so, else those with a name that begins so. Names
 * are taken as written: the word forms PostgreSQL knows would take Виктор for Виктория.
 */
export function peopleCalled(word: string, people: readonly PersonNames[]): string[] {
  const named = (fits: (name: string) => boolean) =>
    people.filter((person) => namesOf(person).some(fits)).map(({ id }) => id);
  const exactly = named((name) => name === word);
  return exactly.length > 0 ? exactly : named((name) => name.startsWith(word));
}

/** The word in any of its forms, or a beginning. Matched against `photo_words(…)`. */
export const wordQuery = (word: string) =>
  sql`(to_tsquery('russian', ${word}) || to_tsquery('simple', ${`${word}:*`}))`;

/**
 * What each word of a search means in this family. Little words (`на`, `the`) are left out when
 * there are others. Albums count only if the caller may see them.
 */
export async function searchPhotos(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  words: readonly string[],
): Promise<WordHits[]> {
  if (words.length === 0) return [];
  // Compiling the plan of a search takes longer than running it.
  await sql`select set_config('jit', 'off', true)`.execute(trx);
  const { rows } = await sql<{ word: string }>`select word from unnest(${[...words]}::text[])
    with ordinality as asked (word, i)
    where numnode(to_tsquery('russian', word)) > 0 order by i`.execute(trx);
  const kept = rows.length > 0 ? rows.map(({ word }) => word) : words;

  const people = await trx
    .selectFrom('person')
    .where('familyId', '=', ctx.familyId)
    .select(['id', 'name', 'surname', 'firstName', 'middleName', 'birthSurname'])
    .orderBy('id')
    .execute();
  // Only places somebody of the family was at: a word is often the name of some town in the world.
  const { rows: seen } = await sql<{ ids: number[] }>`select coalesce(array_agg(distinct id), '{}')
    as ids from (
      select family_id, town_id, region_id, country_id from photo_meta
      union all select family_id, town_id, region_id, country_id from asset_place
    ) as somewhere, unnest(array[town_id, region_id, country_id]) as id
    where family_id = ${ctx.familyId} and id is not null`.execute(trx);
  const placeIds = seen[0]!.ids;
  const hits: WordHits[] = [];
  for (const word of kept) {
    const tags = await trx
      .selectFrom('tag')
      .where('familyId', '=', ctx.familyId)
      .where(sql<boolean>`photo_words(name) @@ ${wordQuery(word)}`)
      .select('id')
      .execute();
    const albums = await visibleAlbums(trx, ctx)
      .where(sql<boolean>`photo_words(album.title) @@ ${wordQuery(word)}`)
      .select('album.id')
      .execute();
    const places = await trx
      .selectFrom('place')
      .where('id', '=', sql<number>`any(${placeIds}::int[])`)
      .where(sql<boolean>`search_words @@ ${wordQuery(word)}`)
      .select('id')
      .execute();
    hits.push({
      word,
      people: peopleCalled(word, people),
      tags: tags.map(({ id }) => id),
      albums: albums.map(({ id }) => id),
      places: places.map(({ id }) => id),
    });
  }
  return hits;
}

/**
 * Whether the row's asset has every word, each of them anywhere. Every source is read once,
 * whatever the number of words: an asset gathers a bit for each word it has.
 */
export function hasAllWords(ctx: FamilyContext, hits: readonly WordHits[]): RawBuilder<boolean> {
  const queries = hits.map(({ word }) => wordQuery(word));
  const bits = queries.map((q, i) => sql`case when search_words @@ ${q} then ${bit(i)} else 0 end`);
  const sources = [
    sql`select id as asset_id, ${sql.join(bits, sql` | `)} as mask from asset
      where family_id = ${ctx.familyId}
        and (${sql.join(
          queries.map((q) => sql`search_words @@ ${q}`),
          sql` or `,
        )})`,
  ];
  const people = masks(hits.map((hit) => hit.people));
  if (people) {
    sources.push(sql`select face.asset_id, hit.mask from face
      join ${people} on hit.id = face.person_id
      where face.family_id = ${ctx.familyId} and face.state = 'named'`);
  }
  const tags = masks(hits.map((hit) => hit.tags));
  if (tags) {
    sources.push(sql`select asset_tag.asset_id, hit.mask from asset_tag
      join ${tags} on hit.id = asset_tag.tag_id where asset_tag.family_id = ${ctx.familyId}`);
  }
  const albums = masks(hits.map((hit) => hit.albums));
  if (albums) {
    sources.push(sql`select album_asset.asset_id, hit.mask from album_asset
      join ${albums} on hit.id = album_asset.album_id
      where album_asset.family_id = ${ctx.familyId}`);
  }
  const places = masks(
    hits.map((hit) => hit.places),
    'int',
  );
  if (places) {
    sources.push(sql`select asset.id as asset_id, hit.mask from photo_meta
      join asset on asset.blob_id = photo_meta.blob_id
      cross join unnest(array[town_id, region_id, country_id]) as place_id
      join ${places} on hit.id = place_id
      where photo_meta.family_id = ${ctx.familyId} and asset.family_id = ${ctx.familyId}
        and ${asFileSays}`);
    sources.push(sql`select asset_place.asset_id, hit.mask from asset_place
      cross join unnest(array[town_id, region_id, country_id]) as place_id
      join ${places} on hit.id = place_id
      where asset_place.family_id = ${ctx.familyId}`);
  }
  return sql<boolean>`asset.id in (
    select asset_id from (${sql.join(sources, sql` union all `)}) as word_hit
    group by asset_id having bit_or(mask) = ${sql.lit(2 ** hits.length - 1)})`;
}

const bit = (i: number) => sql.lit(2 ** i);

/** The ids found for the words, one list for each, as a table `hit (id, mask)`; null: none. */
function masks<T extends string | number>(
  lists: readonly (readonly T[])[],
  type: 'uuid' | 'int' = 'uuid',
): RawBuilder<unknown> | null {
  const found = new Map<T, number>();
  lists.forEach((ids, i) => {
    for (const id of ids) found.set(id, (found.get(id) ?? 0) | (2 ** i));
  });
  if (found.size === 0) return null;
  return sql`unnest(${[...found.keys()]}::${sql.raw(type)}[], ${[...found.values()]}::int[]) as hit (id, mask)`;
}
