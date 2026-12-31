import { Injectable, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { isUuid } from './ids.js';
import { deleteRights, mayDelete } from './trash/rights.js';
import {
  type FilterQuery,
  NO_FILTER,
  type TimelineFilter,
  invalid,
  isFavorite,
  matchingAssets,
  parseFilter,
  resolveFilter,
} from './timeline-filter.js';
import { type Visibility, mayChangeVisibility } from './visibility.js';

/** One photo or video in the timeline. Local times are wall-clock text, never shifted by a zone. */
export interface TimelineItem {
  id: string;
  /** `document` only in the trash: the timeline lists photos and videos. */
  kind: 'photo' | 'video' | 'document';
  status: 'processing' | 'ready' | 'failed';
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** The capture time as shot, and its offset in minutes when the file states one. */
  takenAt: { local: string; offset: number | null } | null;
  /** What the timeline sorts and groups by: capture time, else file date, else upload time. */
  sortAt: string;
  originalName: string;
  /** Whether the caller may move it to the trash. */
  canDelete: boolean;
  /** Who sees it: its owner only, or the whole family. */
  visibility: Visibility;
  /** Whether the caller may change who sees it (its owner, while it is not in the trash). */
  canChangeVisibility: boolean;
  /** The caller's own favorite; never in the trash. */
  favorite: boolean;
  /** Changes with the picture shown (A8c): goes into the URLs of its previews. */
  pictureVersion: number;
}

export interface TimelinePage {
  items: TimelineItem[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

export interface TimelineMonth {
  /** `YYYY-MM` of `sortAt`. */
  month: string;
  photos: number;
  videos: number;
  /**
   * The sum of the items' `width / height`, each at most 4, and 1 for one without a size: what the
   * web needs to know how tall a month is before it loads.
   */
  ratio: number;
}

export interface TimelineSummary {
  months: TimelineMonth[];
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
/** `YYYY-MM-DDTHH:mm:ss.SSS`, the wire format of local times. */
export const LOCAL_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.MS';
const MONTH = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/;

export interface Cursor {
  sortAt: string;
  id: string;
}

export function parseLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw invalid('limit');
  const limit = Number(value);
  if (limit < 1 || limit > MAX_LIMIT) throw invalid('limit');
  return limit;
}

/** `YYYY-MM`, or null when not asked for. */
export function parseMonth(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !MONTH.test(value)) throw invalid('month');
  return value;
}

export function parseCursor(value: unknown): Cursor | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw invalid('cursor');
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw invalid('cursor');
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' ||
    typeof parsed[1] !== 'string' ||
    !LOCAL.test(parsed[0]) ||
    Number.isNaN(Date.parse(`${parsed[0]}Z`)) ||
    !isUuid(parsed[1])
  ) {
    throw invalid('cursor');
  }
  return { sortAt: parsed[0], id: parsed[1] };
}

export const encodeCursor = (item: { sortAt: string; id: string }) =>
  Buffer.from(JSON.stringify([item.sortAt, item.id])).toString('base64url');

/** The family's photos and videos, newest first, as the caller may see them. */
@Injectable()
export class TimelineService {
  constructor(private readonly familyDb: FamilyDb) {}

  async page(
    ctx: FamilyContext,
    query: { cursor?: unknown; limit?: unknown; month?: unknown } & FilterQuery,
  ): Promise<TimelinePage> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);
    const month = parseMonth(query.month);
    const filter = parseFilter(query);
    const { rows, rights } = await this.familyDb.run(ctx, async (trx) => ({
      rows: await this.pageQuery(
        trx,
        ctx,
        cursor,
        limit + 1,
        month,
        await resolveFilter(trx, ctx, filter),
      ).execute(),
      rights: await deleteRights(trx, ctx),
    }));
    const items = rows
      .slice(0, limit)
      .map((row) => toItem(row, mayDelete(rights, ctx, row), mayChangeVisibility(ctx, row)));
    return {
      items,
      nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]!) : null,
    };
  }

  async summary(ctx: FamilyContext, query: FilterQuery = {}): Promise<TimelineSummary> {
    const filter = parseFilter(query);
    const rows = await this.familyDb.run(ctx, async (trx) =>
      matchingAssets(trx, ctx, await resolveFilter(trx, ctx, filter))
        .innerJoin('blob', 'blob.id', 'asset.blobId')
        .select([
          sql<string>`to_char(asset.sort_at, 'YYYY-MM')`.as('month'),
          sql<number>`count(*) filter (where asset.kind = 'photo')::int`.as('photos'),
          sql<number>`count(*) filter (where asset.kind = 'video')::int`.as('videos'),
          sql<number>`round(sum(case
            when blob.width > 0 and blob.height > 0
              then least(blob.width::numeric / blob.height, 4)
            else 1 end), 3)::float8`.as('ratio'),
        ])
        .groupBy(sql`to_char(asset.sort_at, 'YYYY-MM')`)
        .orderBy('month', 'desc')
        .execute(),
    );
    return { months: rows };
  }

  async get(ctx: FamilyContext, id: string): Promise<TimelineItem> {
    if (!isUuid(id)) throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
    const { row, rights } = await this.familyDb.run(ctx, async (trx) => ({
      row: await timelineItems(trx, ctx).where('asset.id', '=', id).executeTakeFirst(),
      rights: await deleteRights(trx, ctx),
    }));
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
    return toItem(row, mayDelete(rights, ctx, row), mayChangeVisibility(ctx, row));
  }

  /** One page of the timeline or of one month, in index order; exposed for the plan test. */
  pageQuery(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    cursor: Cursor | null,
    limit: number,
    month: string | null = null,
    filter: TimelineFilter = NO_FILTER,
  ) {
    let query = timelineItems(trx, ctx, filter);
    if (cursor) {
      query = query.where(
        sql<boolean>`(asset.sort_at, asset.id) < (${cursor.sortAt}::timestamp, ${cursor.id}::uuid)`,
      );
    }
    if (month) {
      const start = sql`${`${month}-01`}::timestamp`;
      query = query
        .where(sql<boolean>`asset.sort_at >= ${start}`)
        .where(sql<boolean>`asset.sort_at < ${start} + interval '1 month'`);
    }
    return query
      .where('asset.familyId', '=', ctx.familyId)
      .orderBy('asset.sortAt', 'desc')
      .orderBy('asset.id', 'desc')
      .limit(limit);
  }
}

/**
 * The timeline's photos and videos the caller may see, with the columns `toItem` needs. Use
 * inside `FamilyDb.run`; albums page through the same rows.
 */
export function timelineItems(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  filter: TimelineFilter = NO_FILTER,
) {
  return matchingAssets(trx, ctx, filter)
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .select([
      'asset.id',
      'asset.kind',
      'asset.status',
      'blob.width',
      'blob.height',
      'blob.durationMs',
      'asset.takenAtOffset',
      'asset.originalName',
      'asset.ownerId',
      'asset.visibility',
      'asset.pictureVersion',
      sql<string | null>`to_char(asset.taken_at_local, ${LOCAL_TEXT})`.as('takenAtLocal'),
      sql<string>`to_char(asset.sort_at, ${LOCAL_TEXT})`.as('sortAt'),
      isFavorite(ctx).as('favorite'),
    ]);
}

export interface ItemRow {
  id: string;
  kind: string;
  status: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  takenAtLocal: string | null;
  takenAtOffset: number | null;
  sortAt: string;
  originalName: string;
  visibility: string;
  pictureVersion: number;
  /** Left out where stars are not shown (the trash). */
  favorite?: boolean;
}

export function toItem(
  row: ItemRow,
  canDelete: boolean,
  canChangeVisibility: boolean,
): TimelineItem {
  return {
    id: row.id,
    kind: row.kind as TimelineItem['kind'],
    status: row.status as TimelineItem['status'],
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    takenAt: row.takenAtLocal ? { local: row.takenAtLocal, offset: row.takenAtOffset } : null,
    sortAt: row.sortAt,
    originalName: row.originalName,
    canDelete,
    visibility: row.visibility as Visibility,
    canChangeVisibility,
    favorite: row.favorite ?? false,
    pictureVersion: row.pictureVersion,
  };
}
