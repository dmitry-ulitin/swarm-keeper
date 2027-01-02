import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { releaseFaces } from './face-request.js';
import { type HoldingAlbum, familyAlbumsOf, leaveFamilyAlbums } from './family-albums.js';
import { anyOf } from './ids.js';
import { MAX_IDS, parseIds } from './trash/ids-input.js';
import { withPages } from './pages.js';
import { type Visibility, mayChangeVisibility, visibleAssets } from './visibility.js';

export interface VisibilityResult {
  /** The assets whose visibility changed; ones already at the asked visibility are left out. */
  changed: string[];
}

export interface VisibilityInput {
  ids: string[];
  visibility: Visibility;
  /** The person has agreed that what becomes private leaves the family albums. */
  leaveAlbums: boolean;
}

/** `{ ids, visibility, leaveAlbums? }`: 1 to 500 asset ids, and `private` or `family`. */
export function parseVisibilityInput(body: unknown): VisibilityInput {
  const ids = parseIds(body);
  const { visibility, leaveAlbums = false } = body as {
    visibility?: unknown;
    leaveAlbums?: unknown;
  };
  if (visibility !== 'private' && visibility !== 'family') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'visibility' } });
  }
  if (typeof leaveAlbums !== 'boolean') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'leaveAlbums' } });
  }
  return { ids, visibility, leaveAlbums };
}

/** Who sees an asset: its owner changes it, for a batch at a time. */
@Injectable()
export class VisibilityService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  /**
   * All or nothing: an id the caller cannot see (another member's private asset, another
   * family's, a deleted or unknown one) is NOT_FOUND; a visible one they do not own is FORBIDDEN.
   * Photos that would leave family albums are IN_FAMILY_ALBUMS, unless `leaveAlbums`.
   */
  async set(
    ctx: FamilyContext,
    { ids, visibility, leaveAlbums }: VisibilityInput,
  ): Promise<VisibilityResult> {
    const changed = await unlessDeadlocked(() =>
      this.familyDb.run(ctx, (trx) =>
        setVisibilityIn(trx, ctx, ids, visibility, this.jobs, leaveAlbums),
      ),
    );
    return { changed };
  }

  /** The family albums the caller's own photos among `ids` are in: to ask before they leave them. */
  async albumsOf(ctx: FamilyContext, ids: string[]): Promise<{ albums: HoldingAlbum[] }> {
    return { albums: await this.familyDb.run(ctx, (trx) => familyAlbumsOf(trx, ctx, ids)) };
  }
}

/**
 * `VisibilityService.set` inside the caller's transaction: all or nothing, with the audit
 * events. Returns the ids whose visibility changed. What becomes private leaves the family albums;
 * without `leaveAlbums` photos that are in one are refused, before anything has changed.
 */
export async function setVisibilityIn(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: string[],
  visibility: Visibility,
  jobs: JobsService,
  leaveAlbums = false,
): Promise<string[]> {
  const rows = await visibleAssets(trx, ctx)
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.id', 'in', ids)
    .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
    .forUpdate()
    .execute();
  const found = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const row = found.get(id);
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', params: { id } });
    if (!mayChangeVisibility(ctx, row)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
    }
  }
  const changed = ids.filter((id) => found.get(id)!.visibility !== visibility);
  if (visibility === 'private' && !leaveAlbums) {
    if ((await familyAlbumsOf(trx, ctx, changed)).length > 0) {
      throw new ConflictException({ code: 'IN_FAMILY_ALBUMS', params: {} });
    }
  }
  await write(trx, ctx, changed, visibility, jobs);
  return changed;
}

/** The caller's own family assets in the trash: whoever manages the archive finds them there. */
export const ownTrashedFamily = (trx: Transaction<DB>, ctx: FamilyContext) =>
  trx
    .selectFrom('asset')
    .where('asset.familyId', '=', ctx.familyId)
    .where('asset.ownerId', '=', ctx.userId)
    .where('asset.visibility', '=', 'family')
    .where('asset.deletedAt', 'is not', null)
    .where('asset.pageOf', 'is', null);

/**
 * Makes the caller's own assets in the trash private. One by one that takes a restore first; this
 * is for someone taking back everything at once.
 */
export async function hideOwnTrashedIn(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  jobs: JobsService,
): Promise<void> {
  const rows = await ownTrashedFamily(trx, ctx)
    .select('asset.id')
    .orderBy('asset.id')
    .forUpdate()
    .execute();
  const ids = rows.map((row) => row.id);
  for (let i = 0; i < ids.length; i += MAX_IDS) {
    await write(trx, ctx, ids.slice(i, i + MAX_IDS), 'private', jobs);
  }
}

/**
 * Changes assets that are at the other visibility now, with an audit event for each; what their
 * faces told goes with them, and their place in family albums when they become private. A document's
 * pages change with it, and stay so when taken out.
 */
async function write(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: string[],
  visibility: Visibility,
  jobs: JobsService,
): Promise<void> {
  if (ids.length === 0) return;
  const all = await withPages(trx, ids);
  await trx
    .updateTable('asset')
    .set({
      visibility,
      // Null, as it is, for those that are no pages.
      pageBefore: sql`jsonb_set(page_before, '{visibility}', to_jsonb(${visibility}::text))`,
      updatedAt: new Date(),
    })
    .where('id', '=', anyOf(all))
    .execute();
  for (const id of ids) {
    await recordAuditEvent(trx, {
      familyId: ctx.familyId,
      actorId: ctx.userId,
      action: 'asset.visibility',
      targetType: 'asset',
      targetId: id,
      params: { from: visibility === 'private' ? 'family' : 'private', to: visibility },
    });
  }
  if (visibility === 'private') await leaveFamilyAlbums(trx, ctx, all);
  await releaseFaces(trx, jobs, ctx.familyId, all);
}
