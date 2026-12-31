import { BadRequestException, ConflictException } from '@nestjs/common';
import { MAX_PAGES, isUuid } from '../assets/index.js';

export const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

export const tooManyPages = () =>
  new ConflictException({ code: 'TOO_MANY_PAGES', params: { max: MAX_PAGES } });

/** `{ assetIds }`: `min` to 100 different asset ids. */
export function parsePageIds(body: unknown, min: number): string[] {
  const ids = (body as { assetIds?: unknown } | null | undefined)?.assetIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && isUuid(id))) {
    throw invalid('assetIds');
  }
  const asked = (ids as string[]).map((id) => id.toLowerCase());
  if (asked.length < min || new Set(asked).size !== asked.length) throw invalid('assetIds');
  if (asked.length > MAX_PAGES) throw tooManyPages();
  return asked;
}
