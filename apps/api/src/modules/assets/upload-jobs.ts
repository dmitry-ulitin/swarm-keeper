import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { VERIFY_UPLOAD, type VerifyUploadJob } from './jobs.js';
import { VerifyUpload } from './verify-upload.js';

/** Registers the assets module's job handlers, in the worker process only. */
@Injectable()
export class UploadJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly verify: VerifyUpload,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    await this.jobs.work<VerifyUploadJob>(VERIFY_UPLOAD, (job) => this.verify.run(job));
  }
}
