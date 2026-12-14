import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { UploadJobs } from './upload-jobs.js';
import { UploadsController } from './uploads.controller.js';
import { UploadsService } from './uploads.service.js';
import { VerifyUpload } from './verify-upload.js';

/** Files of the archive: uploads, verification and (later) assets. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  controllers: [UploadsController],
  providers: [UploadsService, VerifyUpload, CleanupUploads, UploadJobs],
})
export class AssetsModule {}
