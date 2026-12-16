import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../../database/index.js';
import { PurgeService, purgeAssets } from './purge.service.js';
import { TRASH_DAYS } from './trash.service.js';
import { restoreMemberFiles } from '../../identity/index.js';

const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The nightly purge: items in the trash for more than 30 days are deleted for good, and objects
 * an earlier purge could not delete are tried again. Runs per family as the system actor.
 */
@Injectable()
export class PurgeExpired {
  private readonly logger = new Logger('PurgeExpired');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly purger: PurgeService,
  ) {}

  /** Returns how many assets were deleted for good. */
  async run(now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - TRASH_DAYS * DAY_MS);
    const families = await this.db.selectFrom('organization').select('id').execute();
    let purged = 0;
    for (const { id: familyId } of families) {
      const ctx = { familyId, userId: SYSTEM_ACTOR };
      // Members who came back get their files first, should the hook on their return have failed.
      await this.familyDb.run(ctx, async (trx) => {
        const owners = await trx
          .selectFrom('asset')
          .innerJoin('member', (join) =>
            join
              .onRef('member.userId', '=', 'asset.ownerId')
              .on('member.organizationId', '=', familyId),
          )
          .select('asset.ownerId')
          .distinct()
          .where('asset.familyId', '=', familyId)
          .where('asset.trashedWithMember', '=', true)
          .execute();
        for (const { ownerId } of owners) {
          if (ownerId) await restoreMemberFiles(trx, familyId, ownerId);
        }
      });
      for (;;) {
        const batch = await this.familyDb.run(ctx, async (trx) => {
          const ids = (
            await trx
              .selectFrom('asset')
              .select('id')
              .where('familyId', '=', familyId)
              .where('deletedAt', '<', before)
              .orderBy('id')
              .limit(BATCH)
              .execute()
          ).map((a) => a.id);
          await purgeAssets(trx, familyId, null, ids);
          return ids.length;
        });
        purged += batch;
        if (batch < BATCH) break;
      }
      await this.purger.sweep(familyId);
    }
    if (purged > 0) this.logger.log(`Deleted ${purged} expired items for good`);
    return purged;
  }
}
