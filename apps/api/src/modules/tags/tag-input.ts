import { BadRequestException } from '@nestjs/common';
import { parseIds, parseText } from '../assets/index.js';

export const MAX_TAG = 100;
/** The most tags one asset carries, and one request names. */
export const MAX_TAGS = 20;

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/** Up to 20 tag names, trimmed, duplicates dropped whatever their case (the first spelling stays). */
export function parseTagNames(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_TAGS) throw invalid(field);
  const seen = new Map<string, string>();
  for (const item of value) {
    const name = parseText(item, MAX_TAG, field);
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

/** `{ from, to }`: a tag's name in any case, and the name it gets (trimmed, 1–100). */
export function parseTagRename(body: unknown): { from: string; to: string } {
  if (!body || typeof body !== 'object') throw invalid('body');
  const { from, to } = body as { from?: unknown; to?: unknown };
  return { from: parseText(from, MAX_TAG, 'from'), to: parseText(to, MAX_TAG, 'to') };
}

/** `{ ids, add?, remove? }`: at least one name, and none both added and removed. */
export function parseTagChange(body: unknown): { ids: string[]; add: string[]; remove: string[] } {
  const ids = parseIds(body);
  const sent = body as { add?: unknown; remove?: unknown };
  const add = parseTagNames(sent.add ?? [], 'add');
  const remove = parseTagNames(sent.remove ?? [], 'remove');
  if (add.length + remove.length === 0) throw invalid('add');
  const added = new Set(add.map((name) => name.toLowerCase()));
  if (remove.some((name) => added.has(name.toLowerCase()))) throw invalid('remove');
  return { ids, add, remove };
}
