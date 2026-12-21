import { BadRequestException } from '@nestjs/common';
import { isUuid } from '../assets/index.js';
import { EXPORT_MAX_ITEMS } from './export-limits.js';

export type ExportTarget = { assetIds: string[] } | { albumId: string };
export type ExportFormat = 'original' | 'jpeg';

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/** Exactly one of `assetIds` (1 to 5000 UUIDs, duplicates dropped) and `albumId`. */
export function parseEstimateInput(body: unknown): { target: ExportTarget } {
  const b = (body ?? {}) as Record<string, unknown>;
  const ids = b['assetIds'];
  const albumId = b['albumId'];
  if ((ids === undefined) === (albumId === undefined)) throw invalid('assetIds');
  if (albumId !== undefined) {
    if (typeof albumId !== 'string' || !isUuid(albumId)) throw invalid('albumId');
    return { target: { albumId: albumId.toLowerCase() } };
  }
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > EXPORT_MAX_ITEMS) {
    throw invalid('assetIds');
  }
  if (!ids.every((id): id is string => typeof id === 'string' && isUuid(id))) {
    throw invalid('assetIds');
  }
  return { target: { assetIds: [...new Set(ids.map((id) => id.toLowerCase()))] } };
}

export function parseExportInput(body: unknown): { target: ExportTarget; format: ExportFormat } {
  const { target } = parseEstimateInput(body);
  const format = ((body ?? {}) as Record<string, unknown>)['format'];
  if (format !== 'original' && format !== 'jpeg') throw invalid('format');
  return { target, format };
}
