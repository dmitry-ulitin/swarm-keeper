import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { PurgeService } from '../assets/index.js';
import { EXPORT_STUCK_DAYS } from '../exports/index.js';

const DAY_MS = 86_400_000;

/**
 * Nightly: the ZIPs of shared albums go a day after they failed, became outdated or were followed
 * by a newer ready one, so that nobody loses a file they just waited for; the newest ready one of
 * a link goes when it expires. One waiting or being built untouched for 2 days is given up as
 * failed, or its link could never have another. Objects are parked in `orphan_object` in the same
 * transaction and deleted by the sweep.
 */
@Injectable()
export class LinkZipCleanup {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly purge: PurgeService,
  ) {}

  async run(now: Date = new Date()): Promise<void> {
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const stale = new Date(now.getTime() - EXPORT_STUCK_DAYS * DAY_MS);
    const families = await this.db.selectFrom('organization').select('id').execute();
    for (const { id: familyId } of families) {
      await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        // Newest first: the first ready one met of a link is the one friends are given.
        const rows = await trx
          .selectFrom('albumLinkZip')
          .select(['id', 'linkId', 'status', 'storageKey', 'updatedAt', 'expiresAt'])
          .where('familyId', '=', familyId)
          .orderBy('id', 'desc')
          .forUpdate()
          .execute();
        const withReady = new Set<string>();
        const gone: typeof rows = [];
        const stuck: typeof rows = [];
        for (const row of rows) {
          if (row.status === 'queued' || row.status === 'building') {
            if (row.updatedAt < stale) stuck.push(row);
          } else if (row.status === 'ready') {
            const newest = !withReady.has(row.linkId);
            withReady.add(row.linkId);
            const expired = row.expiresAt !== null && row.expiresAt < now;
            if (expired || (!newest && row.updatedAt < dayAgo)) gone.push(row);
          } else if (row.updatedAt < dayAgo) {
            gone.push(row);
          }
        }

        const keys = [...gone, ...stuck].flatMap((row) => row.storageKey ?? []);
        if (keys.length > 0) {
          await trx
            .insertInto('orphanObject')
            .values(keys.map((storageKey) => ({ familyId, storageKey })))
            .execute();
        }
        if (gone.length > 0) {
          await trx
            .deleteFrom('albumLinkZip')
            .where(
              'id',
              'in',
              gone.map((row) => row.id),
            )
            .execute();
        }
        if (stuck.length > 0) {
          await trx
            .updateTable('albumLinkZip')
            .set({ status: 'failed', storageKey: null, updatedAt: now })
            .where(
              'id',
              'in',
              stuck.map((row) => row.id),
            )
            .execute();
        }
      });
      await this.purge.sweep(familyId);
    }
  }
}
