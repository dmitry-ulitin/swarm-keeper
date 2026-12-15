import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import {
  CLEANUP_UPLOADS,
  PROCESS_BLOB,
  PURGE_TRASH,
  type ProcessBlobJob,
  TRANSCODE_VIDEO,
  type TranscodeVideoJob,
  VERIFY_UPLOAD,
  type VerifyUploadJob,
} from './jobs.js';
import { ProcessBlob } from './process-blob.js';
import { TranscodeVideo } from './transcode-video.js';
import { PurgeExpired } from './trash/purge-expired.js';
import { VerifyUpload } from './verify-upload.js';

/** Registers the assets module's job handlers, in the worker process only. */
@Injectable()
export class UploadJobs implements OnApplicationBootstrap {
  constructor(
    private readonly jobs: JobsService,
    private readonly verify: VerifyUpload,
    private readonly cleanup: CleanupUploads,
    private readonly process: ProcessBlob,
    private readonly transcode: TranscodeVideo,
    private readonly purgeExpired: PurgeExpired,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.jobs.isWorker) {
      return;
    }
    await this.jobs.work<VerifyUploadJob>(VERIFY_UPLOAD, (job) => this.verify.run(job));
    // Decoding holds a whole image in memory (a large HEIC: hundreds of MB): two at a time.
    await this.jobs.work<ProcessBlobJob>(
      PROCESS_BLOB,
      (job, attempt) => this.process.run(job, attempt),
      {
        concurrency: 2,
      },
    );
    // ffmpeg takes every core for minutes to hours: one rendition at a time, on its own queue so
    // photos never wait behind it.
    await this.jobs.work<TranscodeVideoJob>(
      TRANSCODE_VIDEO,
      (job, attempt) => this.transcode.run(job, attempt),
      { concurrency: 1 },
    );
    await this.jobs.work(CLEANUP_UPLOADS, async () => {
      await this.cleanup.run();
    });
    await this.jobs.work(PURGE_TRASH, async () => {
      await this.purgeExpired.run();
    });
    // Nightly, UTC.
    await this.jobs.schedule(CLEANUP_UPLOADS, '17 3 * * *');
    await this.jobs.schedule(PURGE_TRASH, '47 3 * * *');
  }
}
