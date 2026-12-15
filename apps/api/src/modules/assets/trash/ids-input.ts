import { BadRequestException } from '@nestjs/common';
import { isUuid } from '../ids.js';

/** A request names at most this many assets. */
export const MAX_IDS = 500;

/** `{ ids }`: 1 to 500 asset ids, each a UUID, duplicates dropped. */
export function parseIds(body: unknown): string[] {
  const ids = (body as { ids?: unknown } | null)?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_IDS ||
    !ids.every((id): id is string => typeof id === 'string' && isUuid(id))
  ) {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'ids' } });
  }
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}
