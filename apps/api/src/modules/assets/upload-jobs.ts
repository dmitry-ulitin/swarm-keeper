import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsService } from '../jobs/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { BuildPdf } from './build-pdf.js';
import {
  BUILD_PDF,
  type BuildPdfJob,
  CLEANUP_UPLOADS,
  EXTRACT_TEXT,
  type ExtractTextJob,
  PROCESS_BLOB,
  PURGE_TRASH,
  type ProcessBlobJob,
  RENDER_EDITS,
  type RenderEditsJob,
  TEXT_SAFETY_NET,
  TRANSCODE_VIDEO,
  type TranscodeVideoJob,
  VERIFY_UPLOAD,
  type VerifyUploadJob,
} from './jobs.js';
import { ExtractText } from './extract-text.js';
import { TextSafetyNet } from './text-safety-net.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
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
    private readonly extractText: ExtractText,
    private readonly textSafetyNet: TextSafetyNet,
    private readonly transcode: TranscodeVideo,
    private readonly renderEdits: RenderEdits,
    private readonly buildPdf: BuildPdf,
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
    // OCR keeps a core busy for seconds a page and a scan has up to 100: one blob at a time, on its
    // own queue so previews never wait behind it.
    await this.jobs.work<ExtractTextJob>(
      EXTRACT_TEXT,
      (job, attempt) => this.extractText.run(job, attempt),
      { concurrency: 1 },
    );
    // A 48 MP photo is about 190 MB decoded: one at a time. On its own queue, as somebody waits for
    // the turn they asked for, and an import of thousands of photos would hold it up.
    await this.jobs.work<RenderEditsJob>(
      RENDER_EDITS,
      (job, attempt) => this.renderEdits.run(job, attempt),
      { concurrency: 1 },
    );
    // Somebody waits for this one too; it holds one picture at a time.
    await this.jobs.work<BuildPdfJob>(
      BUILD_PDF,
      (job, attempt) => this.buildPdf.run(job, attempt),
      { concurrency: 1 },
    );
    await this.jobs.work(CLEANUP_UPLOADS, async () => {
      await this.cleanup.run();
    });
    await this.jobs.work(PURGE_TRASH, async () => {
      await this.purgeExpired.run();
    });
    await this.jobs.work(TEXT_SAFETY_NET, async () => {
      await this.textSafetyNet.run();
    });
    // Nightly, UTC.
    await this.jobs.schedule(CLEANUP_UPLOADS, '17 3 * * *');
    await this.jobs.schedule(TEXT_SAFETY_NET, '27 3 * * *');
    await this.jobs.schedule(PURGE_TRASH, '47 3 * * *');
    // And once now: documents from before A8b get their text without waiting for the night.
    await this.jobs.sendNow(TEXT_SAFETY_NET);
  }
}
