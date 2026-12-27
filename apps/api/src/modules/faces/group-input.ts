import { BadRequestException, NotFoundException } from '@nestjs/common';
import { isUuid } from '../assets/index.js';

export const MAX_GROUPS = 100;
export const DEFAULT_GROUPS = 50;
export const MAX_GROUP_FACES = 200;
export const DEFAULT_GROUP_FACES = 100;
/** The largest count PostgreSQL's `integer` holds. */
const MAX_COUNT = 2 ** 31 - 1;

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/** Faces that look alike: somebody's suggestion, or a group nobody named. */
export interface GroupKey {
  suggested: boolean;
  /** The person's id, or the group's. */
  id: string;
}

export interface GroupCursor extends GroupKey {
  count: number;
}

export interface GroupsQuery {
  rare: boolean;
  person: string | null;
  cursor: GroupCursor | null;
  limit: number;
}

/** The last face of a page: how good it is (see `GOODNESS`), and its id. */
export interface FaceCursor {
  goodness: number;
  id: string;
}

export const formatKey = ({ suggested, id }: GroupKey) => `${suggested ? 'p' : 'g'}:${id}`;

/** Null when it is not a key at all. */
export function readKey(key: string): GroupKey | null {
  const [kind, id, ...rest] = key.split(':');
  if ((kind !== 'p' && kind !== 'g') || !id || !isUuid(id) || rest.length > 0) return null;
  return { suggested: kind === 'p', id: id.toLowerCase() };
}

/** An unknown key and one that is not a key at all are the same to the caller. */
export function parseKey(key: string): GroupKey {
  const read = readKey(key);
  if (read === null) throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
  return read;
}

function parseLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw invalid('limit');
  const limit = Number(value);
  if (limit < 1 || limit > max) throw invalid('limit');
  return limit;
}

const encode = (values: unknown[]) => Buffer.from(JSON.stringify(values)).toString('base64url');

/** The values of a cursor; an empty list, which no cursor holds, when it cannot be read. */
function decode(value: unknown): unknown[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const encodeGroupCursor = (g: GroupCursor) => encode([g.suggested, g.count, g.id]);
export const encodeFaceCursor = (f: FaceCursor) => encode([f.goodness, f.id]);

function parseGroupCursor(value: unknown): GroupCursor | null {
  if (value === undefined) return null;
  const [suggested, count, id] = decode(value);
  if (
    typeof suggested !== 'boolean' ||
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    Math.abs(count) > MAX_COUNT ||
    typeof id !== 'string' ||
    !isUuid(id)
  ) {
    throw invalid('cursor');
  }
  return { suggested, count, id };
}

function parseFaceCursor(value: unknown): FaceCursor | null {
  if (value === undefined) return null;
  const [goodness, id] = decode(value);
  if (typeof goodness !== 'number' || typeof id !== 'string' || !isUuid(id)) {
    throw invalid('cursor');
  }
  return { goodness, id };
}

/** `?rare=&person=&cursor=&limit=` of the list. */
export function parseGroupsQuery(query: Record<string, unknown>): GroupsQuery {
  const { rare, person, cursor, limit } = query;
  if (rare !== undefined && rare !== 'true' && rare !== 'false') throw invalid('rare');
  if (person !== undefined && (typeof person !== 'string' || !isUuid(person))) {
    throw invalid('person');
  }
  return {
    rare: rare === 'true',
    person: person ?? null,
    cursor: parseGroupCursor(cursor),
    limit: parseLimit(limit, DEFAULT_GROUPS, MAX_GROUPS),
  };
}

/** `?cursor=&limit=` of one group's faces. */
export function parseFacesQuery(query: Record<string, unknown>): {
  cursor: FaceCursor | null;
  limit: number;
} {
  return {
    cursor: parseFaceCursor(query['cursor']),
    limit: parseLimit(query['limit'], DEFAULT_GROUP_FACES, MAX_GROUP_FACES),
  };
}
