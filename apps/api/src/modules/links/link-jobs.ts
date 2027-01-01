import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { BuildLinkZip } from './build-link-zip.js';
import { LinkZipCleanup } from './link-zip-cleanup.js';
import { LINK_ZIP, LINK_ZIP_LARGE, type LinkZipJob } from './link-zip.service.js';

const LINK_ZIP_CLEANUP = 'link.zip-cleanup';

/** The worker's queues of the ZIPs of shared albums; the API only sends to them. */
@Injectable()
export class LinkJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly build: BuildLinkZip,
    private readonly cleanup: LinkZipCleanup,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    // One ZIP at a time per lane, and a small album never waits behind a whole archive.
    for (const lane of [LINK_ZIP, LINK_ZIP_LARGE]) {
      await this.jobs.work<LinkZipJob>(lane, (job, attempt) => this.build.run(job, attempt), {
        concurrency: 1,
      });
    }
    await this.jobs.work(LINK_ZIP_CLEANUP, async () => {
      await this.cleanup.run();
    });
    // Nightly, UTC, after the cleanup of the exports.
    await this.jobs.schedule(LINK_ZIP_CLEANUP, '47 3 * * *');
  }
}
