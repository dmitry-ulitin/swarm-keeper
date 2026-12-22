import { NotFoundException } from '@nestjs/common';
import type { Selectable, Transaction } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { isUuid, orphanKeys } from '../assets/index.js';
import { exportStorageKeys } from '../identity/index.js';
import type { ExportFormat } from './export-input.js';

export type ExportRow = Selectable<DB['export']>;

/** Archive exports come in parts; selections and albums are one ZIP. */
export type ArchiveKind = 'mine' | 'family' | 'departed';
export type ExportKind = 'selection' | 'album' | ArchiveKind;

export const ARCHIVE_KINDS: readonly string[] = ['mine', 'family', 'departed'];

export interface ExportPartView {
  number: number;
  size: number | null;
  status: 'queued' | 'building' | 'ready';
}

/** An export as its requester sees it. */
export interface ExportView {
  id: string;
  kind: ExportKind;
  name: string;
  format: ExportFormat;
  status: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled';
  done: number;
  total: number;
  skipped: number;
  keptOriginal: number;
  size: number | null;
  error: string | null;
  createdAt: string;
  readyAt: string | null;
  expiresAt: string | null;
  /** The ZIPs of an archive export; empty for a selection or an album. */
  parts: ExportPartView[];
}

export const exportNotFound = () => new NotFoundException({ code: 'EXPORT_NOT_FOUND', params: {} });

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

const bytes = (value: string | number | bigint | null): number | null =>
  value === null ? null : Number(value);

/** The rows as views, each with its parts. */
export async function exportViews(trx: Transaction<DB>, rows: ExportRow[]): Promise<ExportView[]> {
  const ids = rows.filter((row) => ARCHIVE_KINDS.includes(row.kind)).map((row) => row.id);
  const parts =
    ids.length === 0
      ? []
      : await trx
          .selectFrom('exportPart')
          .select(['exportId', 'number', 'size', 'status'])
          .where('exportId', 'in', ids)
          .orderBy('number')
          .execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as ExportKind,
    name: row.name,
    format: row.format as ExportFormat,
    status: row.status as ExportView['status'],
    done: row.done,
    total: row.total,
    skipped: row.skipped,
    keptOriginal: row.keptOriginal,
    size: bytes(row.size),
    error: row.error,
    createdAt: iso(row.createdAt)!,
    readyAt: iso(row.readyAt),
    expiresAt: iso(row.expiresAt),
    parts: parts
      .filter((part) => part.exportId === row.id)
      .map((part) => ({
        number: part.number,
        size: bytes(part.size),
        status: part.status as ExportPartView['status'],
      })),
  }));
}

export async function exportView(trx: Transaction<DB>, row: ExportRow): Promise<ExportView> {
  return (await exportViews(trx, [row]))[0]!;
}

/** The objects of these exports are parked for deletion, and their parts hold none any more. */
export async function releaseParts(
  trx: Transaction<DB>,
  familyId: string,
  exportIds: string[],
): Promise<void> {
  if (exportIds.length === 0) return;
  await orphanKeys(trx, familyId, await exportStorageKeys(trx, familyId, exportIds));
  await trx
    .updateTable('exportPart')
    .set({ status: 'queued', storageKey: null, size: null, updatedAt: new Date() })
    .where('exportId', 'in', exportIds)
    .execute();
}

/** Cancels an export still waiting or being built; deletes any other, with its ZIPs. `row` is locked. */
export async function removeExport(
  trx: Transaction<DB>,
  familyId: string,
  row: ExportRow,
): Promise<void> {
  if (row.status === 'queued' || row.status === 'building') {
    // The parts already built go now; the one being built stops at its next check.
    if (ARCHIVE_KINDS.includes(row.kind)) await releaseParts(trx, familyId, [row.id]);
    await trx
      .updateTable('export')
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where('id', '=', row.id)
      .execute();
    return;
  }
  await orphanKeys(trx, familyId, await exportStorageKeys(trx, familyId, [row.id]));
  await trx.deleteFrom('export').where('id', '=', row.id).execute();
}

/** The caller's own export, else EXPORT_NOT_FOUND (another member's included). */
export async function ownExport(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  id: string,
  forUpdate = false,
): Promise<ExportRow> {
  if (!isUuid(id)) throw exportNotFound();
  let q = trx
    .selectFrom('export')
    .selectAll()
    .where('id', '=', id.toLowerCase())
    .where('userId', '=', ctx.userId)
    .where('kind', '!=', 'departed');
  if (forUpdate) q = q.forUpdate();
  const row = await q.executeTakeFirst();
  if (!row) throw exportNotFound();
  return row;
}
