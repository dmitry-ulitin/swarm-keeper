import { BadRequestException } from '@nestjs/common';
import { MAX_TITLE, isUuid } from '../assets/index.js';

export const MAX_TAG = 100;
export const MAX_NAME = 200;
export const MAX_LINKS = 20;
const MAX_QUERY = 100;
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 200;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

export interface DocumentPatch {
  title?: string;
  date?: string | null;
  tagNames?: string[];
  personIds?: string[];
}

/** Where a page starts: after a document (newest first), or an offset into a search's order. */
export type DocumentCursor = { at: string; id: string } | { offset: number };

export interface DocumentQuery {
  cursor: DocumentCursor | null;
  limit: number;
  tag: string | null;
  person: string | null;
  q: string | null;
}

/** A trimmed text of 1 to `max` characters, else INVALID_REQUEST for `field`. */
export function parseText(value: unknown, max: number, field: string): string {
  if (typeof value !== 'string') throw invalid(field);
  const text = value.trim();
  if (text.length === 0 || text.length > max) throw invalid(field);
  return text;
}

/** `YYYY-MM-DD`, a real calendar day from 1000-01-01 to tomorrow (UTC), or null. */
function parseDate(value: unknown): string | null {
  if (value === null) return null;
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  if (!m) throw invalid('date');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo - 1 ||
    date.getUTCDate() !== d ||
    y < 1000 ||
    date.getTime() > tomorrow
  ) {
    throw invalid('date');
  }
  return value as string;
}

/** Up to 20 tag names, trimmed, duplicates dropped whatever their case (the first spelling stays). */
function parseTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_LINKS) throw invalid('tagNames');
  const seen = new Map<string, string>();
  for (const item of value) {
    const name = parseText(item, MAX_TAG, 'tagNames');
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

function parsePersonIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_LINKS) throw invalid('personIds');
  if (!value.every((id) => typeof id === 'string' && isUuid(id))) throw invalid('personIds');
  return [...new Set(value as string[])];
}

/** `{ from, to }`: a tag's name in any case, and the name it gets (trimmed, 1–100). */
export function parseTagRename(body: unknown): { from: string; to: string } {
  if (!body || typeof body !== 'object') throw invalid('body');
  const { from, to } = body as { from?: unknown; to?: unknown };
  return { from: parseText(from, MAX_TAG, 'from'), to: parseText(to, MAX_TAG, 'to') };
}

/** `{ title?, date?, tagNames?, personIds? }`, at least one. */
export function parseDocumentPatch(body: unknown): DocumentPatch {
  if (!body || typeof body !== 'object') throw invalid('body');
  const b = body as Record<string, unknown>;
  const patch: DocumentPatch = {};
  if (b['title'] !== undefined) patch.title = parseText(b['title'], MAX_TITLE, 'title');
  if (b['date'] !== undefined) patch.date = parseDate(b['date']);
  if (b['tagNames'] !== undefined) patch.tagNames = parseTags(b['tagNames']);
  if (b['personIds'] !== undefined) patch.personIds = parsePersonIds(b['personIds']);
  if (Object.keys(patch).length === 0) throw invalid('body');
  return patch;
}

export const encodeDocumentCursor = (row: { cursorAt: string; id: string }) =>
  Buffer.from(JSON.stringify([row.cursorAt, row.id])).toString('base64url');

/** A search's pages go by offset: its order (relevance) has no stable key to page after. */
export const encodeOffsetCursor = (offset: number) =>
  Buffer.from(JSON.stringify(['o', offset])).toString('base64url');

const MAX_OFFSET = 100_000;

function parseCursor(value: unknown): DocumentCursor | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw invalid('cursor');
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/.test(parsed[0]) &&
      typeof parsed[1] === 'string' &&
      isUuid(parsed[1])
    ) {
      return { at: parsed[0], id: parsed[1] };
    }
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed[0] === 'o' &&
      Number.isInteger(parsed[1]) &&
      parsed[1] > 0 &&
      parsed[1] <= MAX_OFFSET
    ) {
      return { offset: parsed[1] as number };
    }
  } catch {
    // Not base64url JSON: refused below.
  }
  throw invalid('cursor');
}

function optionalText(value: unknown, max: number, field: string): string | null {
  if (value === undefined || value === '') return null;
  return parseText(value, max, field);
}

export function parseDocumentQuery(query: Record<string, unknown>): DocumentQuery {
  let limit = DEFAULT_LIMIT;
  if (query['limit'] !== undefined) {
    const raw = query['limit'];
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw invalid('limit');
    limit = Number(raw);
    if (limit < 1 || limit > MAX_LIMIT) throw invalid('limit');
  }
  const person = optionalText(query['person'], 36, 'person');
  if (person !== null && !isUuid(person)) throw invalid('person');
  return {
    cursor: parseCursor(query['cursor']),
    limit,
    tag: optionalText(query['tag'], MAX_TAG, 'tag'),
    person,
    q: optionalText(query['q'], MAX_QUERY, 'q'),
  };
}
