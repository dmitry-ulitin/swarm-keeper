import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { BuildExport } from './build-export.js';
import { type BuildExportJob, EXPORT_BUILD, EXPORT_BUILD_LARGE } from './export-limits.js';

/** The worker's export queues; the API only sends to them. */
@Injectable()
export class ExportJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly build: BuildExport,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    // One ZIP at a time per lane: a whole album converting to JPEG keeps a core and a decoded
    // image busy for hours, and a few photos for a print shop must not wait behind it.
    for (const lane of [EXPORT_BUILD, EXPORT_BUILD_LARGE]) {
      await this.jobs.work<BuildExportJob>(lane, (job, attempt) => this.build.run(job, attempt), {
        concurrency: 1,
      });
    }
  }
}
