import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { isUuid } from '../assets/index.js';
import { EXPORT_MAX_BYTES, EXPORT_MAX_ITEMS } from './export-limits.js';

export type ExportTarget = { assetIds: string[] } | { albumId: string };
export type ExportFormat = 'original' | 'jpeg';

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/** More than one ZIP may hold: says what it may. */
export const exportTooLarge = () =>
  new UnprocessableEntityException({
    code: 'EXPORT_TOO_LARGE',
    params: { maxItems: EXPORT_MAX_ITEMS, maxBytes: EXPORT_MAX_BYTES },
  });

/**
 * Exactly one of `assetIds` (UUIDs, duplicates dropped; over 5000 is EXPORT_TOO_LARGE) and
 * `albumId`.
 */
export function parseEstimateInput(body: unknown): { target: ExportTarget } {
  const b = (body ?? {}) as Record<string, unknown>;
  const ids = b['assetIds'];
  const albumId = b['albumId'];
  if ((ids === undefined) === (albumId === undefined)) throw invalid('assetIds');
  if (albumId !== undefined) {
    if (typeof albumId !== 'string' || !isUuid(albumId)) throw invalid('albumId');
    return { target: { albumId: albumId.toLowerCase() } };
  }
  if (!Array.isArray(ids) || ids.length === 0) throw invalid('assetIds');
  if (!ids.every((id): id is string => typeof id === 'string' && isUuid(id))) {
    throw invalid('assetIds');
  }
  const assetIds = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (assetIds.length > EXPORT_MAX_ITEMS) throw exportTooLarge();
  return { target: { assetIds } };
}

export function parseExportInput(body: unknown): { target: ExportTarget; format: ExportFormat } {
  const { target } = parseEstimateInput(body);
  const format = ((body ?? {}) as Record<string, unknown>)['format'];
  if (format !== 'original' && format !== 'jpeg') throw invalid('format');
  return { target, format };
}
