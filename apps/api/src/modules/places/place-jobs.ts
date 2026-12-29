import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { NAME_PLACES, type NamePlacesJob, PLACES_SAFETY_NET } from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { NamePlaces } from './name-places.js';
import { PlacesSafetyNet } from './places-safety-net.js';

/** Registers the places module's job handlers, in the worker process only. */
@Injectable()
export class PlaceJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly namePlaces: NamePlaces,
    private readonly safetyNet: PlacesSafetyNet,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    // One run does all of a family's photos there are; more at once would only wait for each other.
    await this.jobs.work<NamePlacesJob>(NAME_PLACES, (job) => this.namePlaces.run(job), {
      concurrency: 1,
    });
    await this.jobs.work(PLACES_SAFETY_NET, () => this.safetyNet.run(), { concurrency: 1 });
    await this.jobs.schedule(PLACES_SAFETY_NET, '17 * * * *');
    await this.jobs.sendNow(PLACES_SAFETY_NET);
  }
}
