import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { describeRights, mayDescribe } from './describe-rights.js';
import { type AssetDetails, DetailsService } from './details.service.js';
import { isUuid } from './ids.js';
import { parseText } from './parse-text.js';
import { visibleAssets } from './visibility.js';

export const MAX_DESCRIPTION = 2000;

/** `{ description }`: a text, trimmed, its line breaks `\n`; an empty one or null takes it away. */
export function parseDescription(body: unknown): string | null {
  const description = (body as { description?: unknown } | null)?.description;
  if (description === null) return null;
  if (typeof description !== 'string') {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'description' } });
  }
  const text = description.replace(/\r\n?/g, '\n').trim();
  return text === '' ? null : parseText(text, MAX_DESCRIPTION, 'description');
}

/** What people write about a photo or video; the family shares one text. */
@Injectable()
export class DescriptionService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly details: DetailsService,
  ) {}

  async set(ctx: FamilyContext, id: string, text: string | null): Promise<AssetDetails> {
    await this.familyDb.run(ctx, async (trx) => {
      const asset = isUuid(id)
        ? await visibleAssets(trx, ctx)
            .where('asset.id', '=', id)
            .where('asset.kind', 'in', ['photo', 'video'])
            .select(['asset.ownerId', 'asset.visibility', 'asset.description'])
            .forUpdate()
            .executeTakeFirst()
        : undefined;
      if (!asset) throw new NotFoundException({ code: 'NOT_FOUND', params: { id } });
      if (!mayDescribe(ctx, await describeRights(trx, ctx), asset)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
      }
      if (asset.description === text) return;
      await trx
        .updateTable('asset')
        .set({ description: text, updatedAt: new Date() })
        .where('id', '=', id)
        .execute();
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.update',
        targetType: 'asset',
        targetId: id,
        params: { fields: ['description'] },
      });
    });
    return this.details.details(ctx, id);
  }
}
