import { BadRequestException, applyDecorators } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { isUuid } from './ids.js';
import { parseText } from './parse-text.js';
import { type Cells, MAX_CELLS, MAX_LEVEL, inCells, parseCells } from './place-cells.js';
import { type WordHits, hasAllWords, searchPhotos } from './photo-search.js';
import { searchWords } from './search-words.js';
import { type Visibility, visibleAssets } from './visibility.js';

/** Which of the photos and videos the caller sees are asked for; null: any. */
export interface TimelineFilter {
  /** `me`: the caller's own. */
  owner: 'me' | null;
  visibility: Visibility | null;
  /** Uploaded at this moment or later (ISO 8601, UTC). */
  uploadedAfter: string | null;
  kind: 'photo' | 'video' | null;
  /** Only the caller's own favorites. */
  favorite: boolean;
  /** Only photos with all of these people on them, by confirmed names (ids); empty: any. */
  person: string[];
  /** Only photos and videos with all of these tags, by name in any case; empty: any. */
  tag: string[];
  /** Only what was taken in these cells of the map, or has no place at all. */
  place: Cells | 'none' | null;
  /** Only what has all of these words, each anywhere; empty: any. */
  search: readonly WordHits[];
}

/** A filter as asked for: `resolveFilter` finds what its words mean. */
export type AskedFilter = Omit<TimelineFilter, 'search'> & { words: string[] };

export const NO_FILTER: TimelineFilter = {
  owner: null,
  visibility: null,
  uploadedAfter: null,
  kind: null,
  favorite: false,
  person: [],
  tag: [],
  place: null,
  search: [],
};

/** The filter's query parameters as they came. */
export type FilterQuery = Partial<Record<Exclude<keyof TimelineFilter, 'search'> | 'q', unknown>>;

const INSTANT = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T | null {
  if (value === undefined) return null;
  const found = allowed.find((one) => one === value);
  if (found === undefined) throw invalid(field);
  return found;
}

function parseInstant(field: string, value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !INSTANT.test(value)) throw invalid(field);
  const date = new Date(value);
  // A day the month does not have rolls over to the next one instead of failing.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw invalid(field);
  }
  return date.toISOString();
}

const MAX_PEOPLE = 10;
const MAX_TAGS = 10;
const MAX_TAG = 100;
const MAX_SEARCH = 100;

/** A parameter given once or repeated, up to `max` times, each value read by `parse`. */
function parseMany(
  query: Record<string, unknown>,
  field: string,
  max: number,
  parse: (value: unknown) => string,
): string[] {
  // The query parser leaves `person[]` and `person[x]` as names of their own, which would
  // otherwise pass as no filter at all.
  if (Object.keys(query).some((key) => key.startsWith(`${field}[`))) throw invalid(field);
  const sent = query[field];
  if (sent === undefined) return [];
  const values: unknown[] = Array.isArray(sent) ? sent : [sent];
  if (values.length > max) throw invalid(field);
  return [...new Set(values.map(parse))];
}

function parsePerson(value: unknown): string {
  if (typeof value !== 'string' || !isUuid(value)) throw invalid('person');
  return value.toLowerCase();
}

function parsePlace(query: FilterQuery): Cells | 'none' | null {
  let place: Cells | 'none' | null = null;
  parseMany(query, 'place', 1, (value) => {
    place = value === 'none' ? value : typeof value === 'string' ? parseCells(value) : null;
    if (place === null) throw invalid('place');
    return '';
  });
  return place;
}

/** The words of `q`, each once; a text without any asks for nothing. */
function parseSearch(query: FilterQuery): string[] {
  const [q] = parseMany(query, 'q', 1, (value) => {
    if (typeof value === 'string' && value.trim() === '') return '';
    return parseText(value, MAX_SEARCH, 'q');
  });
  return [...new Set(searchWords((q ?? '').normalize('NFC')))];
}

/** Throws `400 INVALID_REQUEST { field }` for a value no parameter takes. */
export function parseFilter(query: FilterQuery): AskedFilter {
  return {
    owner: oneOf('owner', query.owner, ['me']),
    visibility: oneOf('visibility', query.visibility, ['private', 'family']),
    uploadedAfter: parseInstant('uploadedAfter', query.uploadedAfter),
    kind: oneOf('kind', query.kind, ['photo', 'video']),
    favorite: oneOf('favorite', query.favorite, ['true']) !== null,
    person: parseMany(query, 'person', MAX_PEOPLE, parsePerson),
    tag: parseMany(query, 'tag', MAX_TAGS, (value) => parseText(value, MAX_TAG, 'tag')),
    place: parsePlace(query),
    words: parseSearch(query),
  };
}

/** Finds what the words of the filter mean to the caller. Use inside `FamilyDb.run`. */
export async function resolveFilter(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  { words, ...filter }: AskedFilter,
): Promise<TimelineFilter> {
  return { ...filter, search: await searchPhotos(trx, ctx, words) };
}

/** Whether the row's asset is a favorite of the caller's; nobody else's stars are ever read. */
export const isFavorite = (ctx: FamilyContext) => sql<boolean>`exists (
  select from favorite
  where favorite.asset_id = asset.id and favorite.user_id = ${ctx.userId} and favorite.marked)`;

/**
 * Whether the row's photo has a face confirmed as this person. A document that was once a photo
 * keeps its faces, so ask for photos alongside.
 */
const shows = (ctx: FamilyContext, personId: string) => sql<boolean>`exists (
  select from face
  where face.asset_id = asset.id and face.family_id = ${ctx.familyId}
    and face.state = 'named' and face.person_id = ${personId})`;

/** Whether the row's asset has the family's tag of this name, in any case (Postgres's, not JS's). */
const hasTag = (ctx: FamilyContext, name: string) => sql<boolean>`exists (
  select from asset_tag
  where asset_tag.asset_id = asset.id and asset_tag.tag_id = (
    select tag.id from tag
    where tag.family_id = ${ctx.familyId} and lower(tag.name) = lower(${name})))`;

/** Whether the row's file says where it was taken: in one of the cells, or, for null, anywhere. */
const takenIn = (cells: Cells | null) => sql<boolean>`exists (
  select from photo_meta
  where photo_meta.blob_id = asset.blob_id
    and ${cells ? inCells(cells) : sql`photo_meta.x24 is not null`})`;

/**
 * The timeline's photos and videos the caller may see that match `filter`, which only narrows
 * them. Use inside `FamilyDb.run`.
 */
export function matchingAssets(trx: Transaction<DB>, ctx: FamilyContext, filter: TimelineFilter) {
  const { owner, visibility, uploadedAfter, kind, favorite, person, tag, place, search } = filter;
  let seen = visibleAssets(trx, ctx)
    .where('asset.kind', 'in', ['photo', 'video'])
    .$if(owner === 'me', (query) => query.where('asset.ownerId', '=', ctx.userId))
    .$if(visibility !== null, (query) => query.where('asset.visibility', '=', visibility!))
    .$if(uploadedAfter !== null, (query) =>
      query.where('asset.createdAt', '>=', new Date(uploadedAfter!)),
    )
    .$if(kind !== null, (query) => query.where('asset.kind', '=', kind!))
    .$if(favorite, (query) => query.where(isFavorite(ctx)))
    .$if(person.length > 0, (query) => query.where('asset.kind', '=', 'photo'));
  for (const id of person) seen = seen.where(shows(ctx, id));
  for (const name of tag) seen = seen.where(hasTag(ctx, name));
  if (place === 'none') seen = seen.where(sql<boolean>`not ${takenIn(null)}`);
  else if (place) seen = seen.where(takenIn(place));
  if (search.length > 0) seen = seen.where(hasAllWords(ctx, search));
  return seen;
}

/** The filter's parameters in the OpenAPI spec. */
export const ApiTimelineFilter = () =>
  applyDecorators(
    ApiQuery({
      name: 'owner',
      required: false,
      description: "`me`: only the caller's own",
      schema: { type: 'string', enum: ['me'] },
    }),
    ApiQuery({
      name: 'visibility',
      required: false,
      description: 'Only what its owner alone sees, or only what the family sees',
      schema: { type: 'string', enum: ['private', 'family'] },
    }),
    ApiQuery({
      name: 'uploadedAfter',
      required: false,
      description: 'Only what was uploaded at this moment (UTC) or later',
      schema: { type: 'string', format: 'date-time', example: '2026-12-24T12:00:00.000Z' },
    }),
    ApiQuery({
      name: 'kind',
      required: false,
      description: 'Only photos, or only videos',
      schema: { type: 'string', enum: ['photo', 'video'] },
    }),
    ApiQuery({
      name: 'favorite',
      required: false,
      description: "`true`: only the caller's own favorites",
      schema: { type: 'string', enum: ['true'] },
    }),
    ApiQuery({
      name: 'person',
      required: false,
      description:
        'Only photos with all of these people, by confirmed names; repeat the parameter for each',
      style: 'form',
      explode: true,
      schema: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: MAX_PEOPLE },
    }),
    ApiQuery({
      name: 'tag',
      required: false,
      description:
        'Only photos and videos with all of these tags, in any case; repeat the parameter for each',
      style: 'form',
      explode: true,
      schema: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: MAX_TAG },
        maxItems: MAX_TAGS,
      },
    }),
    ApiQuery({
      name: 'place',
      required: false,
      description:
        "Only what was taken at this place of the map, as `/map/circles` and an asset's details " +
        `name it: a level of the grid (0 to ${MAX_LEVEL}) and up to ${MAX_CELLS} of its cells. ` +
        '`none`: only what has no place',
      schema: { type: 'string', example: '12.2048.1361_2049.1361' },
    }),
    ApiQuery({
      name: 'q',
      required: false,
      description:
        'Only photos and videos with all of these words, each in the description, a tag, the ' +
        "name of a person on it, the title of an album it is in (the family's albums and the " +
        "caller's own) or the town, region or country it was taken in. The first 8 words of two characters or more count",
      schema: { type: 'string', maxLength: MAX_SEARCH },
    }),
  );
