import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { HEIF_DECODER, LibheifWasmDecoder } from './media/heif-decoder.js';
import { PreviewsController } from './previews.controller.js';
import { PreviewsService } from './previews.service.js';
import { ProcessBlob } from './process-blob.js';
import { UploadJobs } from './upload-jobs.js';
import { UploadsController } from './uploads.controller.js';
import { UploadsService } from './uploads.service.js';
import { VerifyUpload } from './verify-upload.js';

/** Files of the archive: uploads, verification, processing and previews. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  controllers: [UploadsController, PreviewsController],
  providers: [
    UploadsService,
    VerifyUpload,
    CleanupUploads,
    ProcessBlob,
    PreviewsService,
    ExifToolHost,
    { provide: HEIF_DECODER, useClass: LibheifWasmDecoder },
    UploadJobs,
  ],
})
export class AssetsModule {}
