import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { titleFromName } from './document-title.js';
import { releaseFaces, requestFaces } from './face-request.js';
import { anyOf } from './ids.js';
import { requestText } from './text-request.js';
import { parseIds } from './trash/ids-input.js';
import { mayChangeVisibility, visibleAssets } from './visibility.js';

export type SwitchKind = 'document' | 'photo';

export interface KindResult {
  /** The assets whose kind changed; ones already of the asked kind are left out. */
  changed: string[];
}

/** `{ ids, kind }`: 1 to 500 asset ids, and `document` or `photo`. */
export function parseKindInput(body: unknown): { ids: string[]; kind: SwitchKind } {
  const ids = parseIds(body);
  const kind = (body as { kind?: unknown }).kind;
  if (kind !== 'document' && kind !== 'photo') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'kind' } });
  }
  return { ids, kind };
}

/**
 * Photos ↔ documents, by their owner, all or nothing. A video is never a document and a PDF
 * never a photo (KIND_NOT_CONVERTIBLE). Visibility stays as it is; a document's description
 * stays on the asset when it goes back to photos, and returns with it.
 */
@Injectable()
export class KindService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async set(ctx: FamilyContext, ids: string[], kind: SwitchKind): Promise<KindResult> {
    const changed = await this.familyDb.run(ctx, async (trx) => {
      // Alone: joined to its blob, an asset whose picture changes while it is waited for is not found.
      const rows = await visibleAssets(trx, ctx)
        .where('asset.familyId', '=', ctx.familyId)
        .where('asset.id', 'in', ids)
        .select(['asset.id', 'asset.ownerId', 'asset.kind', 'asset.originalName', 'asset.blobId'])
        .select('asset.pagesVersion')
        .forUpdate()
        .execute();
      const pdfs = new Set(
        (
          await trx
            .selectFrom('blob')
            .select('id')
            .where('id', '=', anyOf(rows.map((r) => r.blobId)))
            .where('mime', '=', 'application/pdf')
            .execute()
        ).map((blob) => blob.id),
      );
      const found = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) {
        const row = found.get(id);
        if (!row) throw new NotFoundException({ code: 'NOT_FOUND', params: { id } });
        if (!mayChangeVisibility(ctx, row)) {
          throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
        }
        // One made of pages is a PDF too, though it shows a picture until that is there.
        const pdf = row.pagesVersion !== null || pdfs.has(row.blobId);
        const stuck = row.kind === 'video' || (kind === 'photo' && pdf);
        if (stuck && row.kind !== kind) {
          throw new ConflictException({ code: 'KIND_NOT_CONVERTIBLE', params: { id } });
        }
      }
      const changed = ids.filter((id) => found.get(id)!.kind !== kind);
      if (changed.length === 0) return changed;
      await trx
        .updateTable('asset')
        .set({ kind, updatedAt: new Date() })
        .where('id', 'in', changed)
        .execute();
      if (kind === 'document') {
        await trx
          .insertInto('documentMeta')
          .values(
            changed.map((id) => ({
              assetId: id,
              familyId: ctx.familyId,
              title: titleFromName(found.get(id)!.originalName),
            })),
          )
          .onConflict((oc) => oc.column('assetId').doNothing())
          .execute();
        // Read for search, unless these bytes were read (or asked for) before.
        await requestText(
          trx,
          this.jobs,
          ctx.familyId,
          changed.map((id) => found.get(id)!.blobId),
        );
      } else {
        // Its faces; those it has from when it was a photo are compared again.
        await requestFaces(
          trx,
          this.jobs,
          ctx.familyId,
          changed.map((id) => found.get(id)!.blobId),
        );
        await releaseFaces(trx, this.jobs, ctx.familyId, changed);
      }
      for (const id of changed) {
        await recordAuditEvent(trx, {
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'asset.kind',
          targetType: 'asset',
          targetId: id,
          params: { from: found.get(id)!.kind, to: kind },
        });
      }
      return changed;
    });
    return { changed };
  }
}
