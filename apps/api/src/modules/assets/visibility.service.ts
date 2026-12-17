import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { parseIds } from './trash/ids-input.js';
import { type Visibility, mayChangeVisibility, visibleAssets } from './visibility.js';

export interface VisibilityResult {
  /** The assets whose visibility changed; ones already at the asked visibility are left out. */
  changed: string[];
}

/** `{ ids, visibility }`: 1 to 500 asset ids, and `private` or `family`. */
export function parseVisibilityInput(body: unknown): { ids: string[]; visibility: Visibility } {
  const ids = parseIds(body);
  const visibility = (body as { visibility?: unknown }).visibility;
  if (visibility !== 'private' && visibility !== 'family') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'visibility' } });
  }
  return { ids, visibility };
}

/** Who sees an asset: its owner changes it, for a batch at a time. */
@Injectable()
export class VisibilityService {
  constructor(private readonly familyDb: FamilyDb) {}

  /**
   * All or nothing: an id the caller cannot see (another member's private asset, another
   * family's, a deleted or unknown one) is NOT_FOUND; a visible one they do not own is FORBIDDEN.
   */
  async set(ctx: FamilyContext, ids: string[], visibility: Visibility): Promise<VisibilityResult> {
    const changed = await this.familyDb.run(ctx, (trx) =>
      setVisibilityIn(trx, ctx, ids, visibility),
    );
    return { changed };
  }
}

/**
 * `VisibilityService.set` inside the caller's transaction: all or nothing, with the audit
 * events. Returns the ids whose visibility changed.
 */
export async function setVisibilityIn(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  ids: string[],
  visibility: Visibility,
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
  if (changed.length === 0) return changed;
  await trx
    .updateTable('asset')
    .set({ visibility, updatedAt: new Date() })
    .where('id', 'in', changed)
    .execute();
  for (const id of changed) {
    await recordAuditEvent(trx, {
      familyId: ctx.familyId,
      actorId: ctx.userId,
      action: 'asset.visibility',
      targetType: 'asset',
      targetId: id,
      params: { from: found.get(id)!.visibility, to: visibility },
    });
  }
  return changed;
}
