import { BadRequestException } from '@nestjs/common';
import { isUuid } from '../assets/index.js';
import { parsePartialDate } from './partial-date.js';

export const CONTACT_KINDS = ['phone', 'email', 'messenger', 'address', 'link'] as const;
export const CONTACT_TYPES = ['mobile', 'home', 'work'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export type ContactType = (typeof CONTACT_TYPES)[number];

export const MAX_NAME = 200;
export const MAX_NAME_PART = 100;
export const MAX_NOTE = 5000;
export const MAX_CONTACTS = 30;
export const MAX_LABEL = 50;
export const MAX_QUERY = 100;
/** The longest contact of any kind: a link. */
export const MAX_CONTACT = 2000;
const MAX_VERSION = 50;

const VALUE_LIMITS: Record<ContactKind, number> = {
  phone: 50,
  email: 254,
  messenger: 200,
  address: 500,
  link: MAX_CONTACT,
};

/** One contact. The label is ready-made (`type`, shown in the reader's language) or one's own. */
export interface Contact {
  kind: ContactKind;
  value: string;
  type: ContactType | null;
  label: string | null;
}

export interface CardInput {
  name?: string;
  surname?: string | null;
  firstName?: string | null;
  middleName?: string | null;
  birthSurname?: string | null;
  birthDate?: string | null;
  deathDate?: string | null;
  note?: string | null;
  contacts?: Contact[];
  /** The card's version the change was made from. */
  version?: string;
}

export const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/** A trimmed text of up to `max` characters, null when there is none. */
function optionalText(value: unknown, max: number, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw invalid(field);
  const text = value.trim();
  if (text.length > max) throw invalid(field);
  return text || null;
}

export function text(value: unknown, max: number, field: string): string {
  const found = optionalText(value, max, field);
  if (found === null) throw invalid(field);
  return found;
}

function date(value: unknown, field: string, yearless: boolean): string | null {
  if (value === null) return null;
  const parsed = parsePartialDate(value, { yearless });
  if (parsed === null) throw invalid(field);
  return parsed;
}

function isWebLink(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function isValue(kind: ContactKind, value: string): boolean {
  if (kind === 'phone') return value.replace(/\D/g, '').length >= 3;
  if (kind === 'email') return /^[^\s@]+@[^\s@]+$/.test(value);
  if (kind === 'link') return isWebLink(value);
  return true;
}

function contact(input: unknown, at: string): Contact {
  if (!input || typeof input !== 'object') throw invalid(at);
  const c = input as Record<string, unknown>;
  const kind = CONTACT_KINDS.find((known) => known === c['kind']);
  if (!kind) throw invalid(`${at}.kind`);
  const value = text(c['value'], VALUE_LIMITS[kind], `${at}.value`);
  if (!isValue(kind, value)) throw invalid(`${at}.value`);
  const type = CONTACT_TYPES.find((known) => known === c['type']) ?? null;
  if (type === null && c['type'] !== null && c['type'] !== undefined) throw invalid(`${at}.type`);
  const label = optionalText(c['label'], MAX_LABEL, `${at}.label`);
  if (type !== null && label !== null) throw invalid(`${at}.label`);
  return { kind, value, type, label };
}

function parseCard(body: unknown): CardInput {
  if (!body || typeof body !== 'object') throw invalid('body');
  const b = body as Record<string, unknown>;
  const card: CardInput = {};
  if (b['name'] !== undefined) card.name = text(b['name'], MAX_NAME, 'name');
  for (const part of ['surname', 'firstName', 'middleName', 'birthSurname'] as const) {
    if (b[part] !== undefined) card[part] = optionalText(b[part], MAX_NAME_PART, part);
  }
  if (b['birthDate'] !== undefined) card.birthDate = date(b['birthDate'], 'birthDate', true);
  if (b['deathDate'] !== undefined) card.deathDate = date(b['deathDate'], 'deathDate', false);
  if (b['note'] !== undefined) card.note = optionalText(b['note'], MAX_NOTE, 'note');
  if (b['contacts'] !== undefined) {
    const list = b['contacts'];
    if (!Array.isArray(list) || list.length > MAX_CONTACTS) throw invalid('contacts');
    card.contacts = list.map((item, i) => contact(item, `contacts.${i}`));
  }
  return card;
}

/** A new card: the shown name is required, the rest is not. */
export function parseNewCard(body: unknown): CardInput & { name: string } {
  const { name, ...rest } = parseCard(body);
  if (name === undefined) throw invalid('name');
  return { ...rest, name };
}

/** A change of a card: at least one field. Contacts replace the list, so they need `version`. */
export function parseCardPatch(body: unknown): CardInput {
  const card = parseCard(body);
  if (Object.keys(card).length === 0) throw invalid('body');
  const version = (body as { version?: unknown }).version;
  if (version !== undefined) card.version = text(version, MAX_VERSION, 'version');
  else if (card.contacts) throw invalid('version');
  return card;
}

/** `{ userId }`: the account a card is given to. */
export function parseUserId(body: unknown): string {
  const userId = (body as { userId?: unknown } | null)?.userId;
  if (typeof userId !== 'string' || !isUuid(userId)) throw invalid('userId');
  return userId;
}

/** `{ faceId }`: the face chosen for a card; null leaves the choice to the archive. */
export function parseFaceId(body: unknown): string | null {
  const faceId = (body as { faceId?: unknown } | null)?.faceId;
  if (faceId === null) return null;
  if (typeof faceId !== 'string' || !isUuid(faceId)) throw invalid('faceId');
  return faceId.toLowerCase();
}

/** What the list is searched by, or null. */
export function parseQuery(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_QUERY) throw invalid('q');
  return value.trim() || null;
}
