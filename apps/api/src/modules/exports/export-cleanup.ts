import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { PurgeService } from '../assets/index.js';
import { EXPORT_KEEP_DAYS, EXPORT_STUCK_DAYS } from './export-limits.js';
import { releaseParts } from './export-view.js';

const DAY_MS = 86_400_000;

/**
 * Nightly: ZIPs past their 7 days go, and failed or cancelled rows a week after they ended.
 * Exports waiting or building untouched for 2 days (a worker killed on the last attempt, say)
 * are given up as failed, so they stop counting toward the 3 being prepared.
 * Objects are parked in `orphan_object` in the same transaction and deleted by the sweep, so a
 * failed delete is tried again the next night.
 */
@Injectable()
export class ExportCleanup {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly purge: PurgeService,
  ) {}

  async run(now: Date = new Date()): Promise<void> {
    const ended = new Date(now.getTime() - EXPORT_KEEP_DAYS * DAY_MS);
    const stale = new Date(now.getTime() - EXPORT_STUCK_DAYS * DAY_MS);
    const families = await this.db.selectFrom('organization').select('id').execute();
    for (const { id: familyId } of families) {
      await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const gone = (
          await trx
            .selectFrom('export')
            .select('id')
            .where((eb) =>
              eb.or([
                eb.and([eb('status', '=', 'ready'), eb('expiresAt', '<', now)]),
                eb.and([eb('status', 'in', ['failed', 'cancelled']), eb('updatedAt', '<', ended)]),
              ]),
            )
            .forUpdate()
            .execute()
        ).map((row) => row.id);
        const stuck = (
          await trx
            .selectFrom('export')
            .select('id')
            .where('status', 'in', ['queued', 'building'])
            .where('updatedAt', '<', stale)
            .forUpdate()
            .execute()
        ).map((row) => row.id);
        await releaseParts(trx, familyId, [...gone, ...stuck]);
        if (gone.length > 0) await trx.deleteFrom('export').where('id', 'in', gone).execute();
        if (stuck.length > 0) {
          await trx
            .updateTable('export')
            .set({ status: 'failed', error: 'PROCESSING_FAILED', storageKey: null, updatedAt: now })
            .where('id', 'in', stuck)
            .execute();
        }
      });
      await this.purge.sweep(familyId);
    }
  }
}
