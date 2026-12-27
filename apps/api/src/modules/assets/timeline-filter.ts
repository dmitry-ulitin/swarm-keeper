import { BadRequestException, applyDecorators } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { isUuid } from './ids.js';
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
}

export const NO_FILTER: TimelineFilter = {
  owner: null,
  visibility: null,
  uploadedAfter: null,
  kind: null,
  favorite: false,
  person: [],
};

/** The filter's query parameters as they came. */
export type FilterQuery = Partial<Record<keyof TimelineFilter, unknown>>;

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

/** `person` given once or repeated; each id once. */
function parsePeople(query: Record<string, unknown>): string[] {
  // The query parser leaves `person[]` and `person[x]` as names of their own, which would
  // otherwise pass as no filter at all.
  if (Object.keys(query).some((key) => key.startsWith('person['))) throw invalid('person');
  const { person } = query;
  if (person === undefined) return [];
  const sent: unknown[] = Array.isArray(person) ? person : [person];
  if (sent.length > MAX_PEOPLE) throw invalid('person');
  const ids = sent.map((id) => {
    if (typeof id !== 'string' || !isUuid(id)) throw invalid('person');
    return id.toLowerCase();
  });
  return [...new Set(ids)];
}

/** Throws `400 INVALID_REQUEST { field }` for a value no parameter takes. */
export function parseFilter(query: FilterQuery): TimelineFilter {
  return {
    owner: oneOf('owner', query.owner, ['me']),
    visibility: oneOf('visibility', query.visibility, ['private', 'family']),
    uploadedAfter: parseInstant('uploadedAfter', query.uploadedAfter),
    kind: oneOf('kind', query.kind, ['photo', 'video']),
    favorite: oneOf('favorite', query.favorite, ['true']) !== null,
    person: parsePeople(query),
  };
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

/**
 * The timeline's photos and videos the caller may see that match `filter`, which only narrows
 * them. Use inside `FamilyDb.run`.
 */
export function matchingAssets(trx: Transaction<DB>, ctx: FamilyContext, filter: TimelineFilter) {
  const { owner, visibility, uploadedAfter, kind, favorite, person } = filter;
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
  );
