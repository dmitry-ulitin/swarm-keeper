import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { describeRights, mayDescribe } from './describe-rights.js';
import { isUuid } from './ids.js';
import { lockWithDocument } from './pages.js';
import { type Edits, type Turn, editsOf, toEdits, turnOf } from './picture-edits.js';
import { requestCopy, showPicture } from './show-picture.js';
import { visibleWithPages } from './visibility.js';

/** Corrections of one picture (A8c): whoever may describe it turns it, for everyone who sees it. */
@Injectable()
export class EditsService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async get(ctx: FamilyContext, id: string): Promise<Edits> {
    return this.familyDb.run(ctx, (trx) => this.read(trx, ctx, id));
  }

  /**
   * `turn` is the whole turn from the uploaded file, not a step: a repeated request changes
   * nothing, and the last one wins. The uploaded file is shown again at once; a turned copy is made
   * by the worker, and until then the asset shows what it did.
   */
  async set(ctx: FamilyContext, id: string, turn: Turn): Promise<Edits> {
    return unlessDeadlocked(() =>
      this.familyDb.run(ctx, async (trx) => {
        await this.turn(trx, ctx, id, turn);
        return this.read(trx, ctx, id);
      }),
    );
  }

  private async turn(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    id: string,
    turn: Turn,
  ): Promise<void> {
    if (isUuid(id)) await lockWithDocument(trx, id);
    // Alone: joined to its blob, an asset whose picture changes while it is waited for is not found.
    const asset = isUuid(id)
      ? await visibleWithPages(trx, ctx)
          .where('asset.id', '=', id)
          .select(['asset.ownerId', 'asset.visibility', 'asset.kind', 'asset.status'])
          .select(['asset.edits', 'asset.editsWanted', 'asset.blobId', 'asset.pagesVersion'])
          .forUpdate()
          .executeTakeFirst()
      : undefined;
    if (!asset) throw notFound(id);
    if (!mayDescribe(ctx, await describeRights(trx, ctx), asset)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
    }
    const { mime } = await trx
      .selectFrom('blob')
      .select('mime')
      .where('id', '=', asset.blobId)
      .executeTakeFirstOrThrow();
    // Of a document made of pages each page is turned; before its first PDF it shows one of them.
    const picture =
      asset.kind !== 'video' && asset.pagesVersion === null && mime.startsWith('image/');
    if (!picture || asset.status !== 'ready') {
      throw new ConflictException({ code: 'EDIT_NOT_SUPPORTED', params: { id } });
    }
    const shown = turnOf(asset.edits);
    if (turn === (asset.editsWanted === null ? shown : turnOf(asset.editsWanted))) return;
    const { familyId } = ctx;
    const edits = editsOf(turn);
    if (turn === shown) {
      await trx
        .updateTable('asset')
        .set({ editsWanted: null, editsError: null, updatedAt: new Date() })
        .where('id', '=', id)
        .execute();
    } else if (edits === null) {
      await showPicture(trx, this.jobs, familyId, id, null);
    } else {
      await requestCopy(trx, this.jobs, familyId, id, edits);
    }
    await recordAuditEvent(trx, {
      familyId,
      actorId: ctx.userId,
      action: 'asset.update',
      targetType: 'asset',
      targetId: id,
      params: { fields: ['turn'] },
    });
  }

  private async read(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<Edits> {
    const row = isUuid(id)
      ? await visibleWithPages(trx, ctx)
          .innerJoin('blob', 'blob.id', 'asset.blobId')
          .where('asset.id', '=', id)
          .select(['asset.edits', 'asset.editsWanted', 'asset.editsError', 'asset.pictureVersion'])
          .select(['blob.width', 'blob.height'])
          .executeTakeFirst()
      : undefined;
    if (!row) throw notFound(id);
    return toEdits(row);
  }
}

const notFound = (id: string) => new NotFoundException({ code: 'NOT_FOUND', params: { id } });
