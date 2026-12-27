import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import {
  CROP_FACE,
  type CropFaceJob,
  FACES_SAFETY_NET,
  FIND_FACES,
  type FindFacesJob,
  GROUP_FACES,
  type GroupFacesJob,
} from '../assets/index.js';
import { JobsService } from '../jobs/index.js';
import { CropFace } from './crop-face.js';
import { hasModels } from './engine/models.js';
import { FacesSafetyNet } from './faces-safety-net.js';
import { FindFaces } from './find-faces.js';
import { GroupFaces } from './group-faces.js';

/** Registers the faces module's job handlers, in the worker process only. */
@Injectable()
export class FaceJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('FaceJobs');

  constructor(
    private readonly jobs: JobsService,
    private readonly findFaces: FindFaces,
    private readonly cropFace: CropFace,
    private readonly groupFaces: GroupFaces,
    private readonly safetyNet: FacesSafetyNet,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    if (hasModels()) {
      // The models keep the processor busy: one photo at a time, on a queue of its own so
      // previews never wait behind it.
      await this.jobs.work<FindFacesJob>(
        FIND_FACES,
        (job, attempt) => this.findFaces.run(job, attempt),
        { concurrency: 1 },
      );
    } else {
      this.logger.warn('Face models are missing (pnpm models:fetch): photos wait');
    }
    // These need no models, only what they found or somebody drew.
    await this.jobs.work<CropFaceJob>(CROP_FACE, (job) => this.cropFace.run(job), {
      concurrency: 1,
    });
    // Runs of one family wait for each other anyway, each holding a connection: one at a time.
    await this.jobs.work<GroupFacesJob>(GROUP_FACES, (job) => this.groupFaces.run(job), {
      concurrency: 1,
    });
    await this.jobs.work(FACES_SAFETY_NET, async () => {
      await this.safetyNet.run();
    });
    // Nightly, UTC.
    await this.jobs.schedule(FACES_SAFETY_NET, '37 3 * * *');
    // And once now: photos from before A15, or from before a new model, do not wait for the night.
    await this.jobs.sendNow(FACES_SAFETY_NET);
  }
}
