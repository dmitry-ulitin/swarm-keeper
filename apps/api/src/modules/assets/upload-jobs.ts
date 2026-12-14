import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { CLEANUP_UPLOADS, VERIFY_UPLOAD, type VerifyUploadJob } from './jobs.js';
import { VerifyUpload } from './verify-upload.js';

/** Registers the assets module's job handlers, in the worker process only. */
@Injectable()
export class UploadJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly verify: VerifyUpload,
    private readonly cleanup: CleanupUploads,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    await this.jobs.work<VerifyUploadJob>(VERIFY_UPLOAD, (job) => this.verify.run(job));
    await this.jobs.work(CLEANUP_UPLOADS, async () => {
      await this.cleanup.run();
    });
    // Nightly, UTC.
    await this.jobs.schedule(CLEANUP_UPLOADS, '17 3 * * *');
  }
}
