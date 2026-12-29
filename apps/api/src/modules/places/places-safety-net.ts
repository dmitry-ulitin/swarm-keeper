import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database, FamilyDb, SYSTEM_ACTOR } from '../../database/index.js';
import { requestPlaces } from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { placesVersion, toName } from './name-places.js';

/**
 * Hourly and when a worker starts: asks for the places of families with photos the present list
 * has not named: those from before A11h, all of them after another list was loaded, and those
 * whose job was lost.
 */
@Injectable()
export class PlacesSafetyNet {
  private readonly logger = new Logger('PlacesSafetyNet');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  async run(): Promise<void> {
    const version = await placesVersion(this.db);
    if (version === null) {
      this.logger.warn('Names of places are missing (pnpm map:fetch, pnpm places:load)');
      return;
    }
    const families = await this.db.selectFrom('organization').select('id').execute();
    for (const { id: familyId } of families) {
      await this.familyDb.run({ familyId, userId: SYSTEM_ACTOR }, async (trx) => {
        const waits = await toName(trx, version).select('blobId').limit(1).executeTakeFirst();
        if (waits) await requestPlaces(trx, this.jobs, familyId);
      });
    }
  }
}
