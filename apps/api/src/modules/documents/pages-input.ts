import { BadRequestException, ConflictException } from '@nestjs/common';
import { MAX_PAGES, isUuid } from '../assets/index.js';

export const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

export const tooManyPages = () =>
  new ConflictException({ code: 'TOO_MANY_PAGES', params: { max: MAX_PAGES } });

/** `{ assetIds }`: asset ids, whatever their number, maybe one twice. */
export function parsePageOrder(body: unknown): string[] {
  const ids = (body as { assetIds?: unknown } | null | undefined)?.assetIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && isUuid(id))) {
    throw invalid('assetIds');
  }
  return (ids as string[]).map((id) => id.toLowerCase());
}

/** `{ assetIds }`: `min` to 100 different asset ids. */
export function parsePageIds(body: unknown, min: number): string[] {
  const asked = parsePageOrder(body);
  if (asked.length < min || new Set(asked).size !== asked.length) throw invalid('assetIds');
  if (asked.length > MAX_PAGES) throw tooManyPages();
  return asked;
}

/** `{ at? }`: the number the first added page gets; the service knows how far it may go. */
export function parseAt(body: unknown): number | undefined {
  const at = (body as { at?: unknown }).at;
  if (at === undefined) return undefined;
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 1) throw invalid('at');
  return at;
}
