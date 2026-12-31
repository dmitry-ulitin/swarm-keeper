import { Global, Module } from '@nestjs/common';
import { FILES_ARE_BACK, type FilesAreBack } from '../identity/index.js';
import { JobsService } from '../jobs/index.js';
import { AssetsController } from './assets.controller.js';
import { StorageModule } from '../storage/index.js';
import { BuildPdf } from './build-pdf.js';
import { CleanupUploads } from './cleanup-uploads.js';
import { ExifToolHost } from './media/exiftool.provider.js';
import { EditsController } from './edits.controller.js';
import { EditsService } from './edits.service.js';
import { ExtractText } from './extract-text.js';
import { facesAreBack } from './face-request.js';
import { FavoriteController } from './favorite.controller.js';
import { FavoriteService } from './favorite.service.js';
import { TextSafetyNet } from './text-safety-net.js';
import { HEIF_DECODER, LibheifWasmDecoder } from './media/heif-decoder.js';
import { OCR_ENGINE, TesseractOcr } from './media/ocr.js';
import { PDF_RENDERER, PdfjsRenderer } from './media/pdf-renderer.js';
import { PreviewsController } from './previews.controller.js';
import { PreviewsService } from './previews.service.js';
import { ProcessBlob } from './process-blob.js';
import { RenderEdits } from './render-edits.js';
import { PurgeExpired } from './trash/purge-expired.js';
import { PurgeService } from './trash/purge.service.js';
import { TrashController } from './trash/trash.controller.js';
import { TrashService } from './trash/trash.service.js';
import { UploadJobs } from './upload-jobs.js';
import { UploadsController } from './uploads.controller.js';
import { UploadsService } from './uploads.service.js';
import { TimelineController } from './timeline.controller.js';
import { TimelineCoversService } from './timeline-covers.service.js';
import { TimelineService } from './timeline.service.js';
import { DescriptionService } from './description.service.js';
import { DetailsService } from './details.service.js';
import { TranscodeVideo } from './transcode-video.js';
import { VerifyUpload } from './verify-upload.js';
import { KindController } from './kind.controller.js';
import { KindService } from './kind.service.js';
import { VisibilityController } from './visibility.controller.js';
import { VisibilityService } from './visibility.service.js';

/** What identity asks of the archive. Global: identity cannot import it, as assets imports identity. */
@Global()
@Module({
  providers: [
    {
      provide: FILES_ARE_BACK,
      inject: [JobsService],
      useFactory:
        (jobs: JobsService): FilesAreBack =>
        (trx, familyId, assetIds) =>
          facesAreBack(trx, jobs, familyId, assetIds),
    },
  ],
  exports: [FILES_ARE_BACK],
})
class ForIdentityModule {}

/** Files of the archive: uploads, verification, processing, video renditions, previews and the timeline. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule, ForIdentityModule],
  controllers: [
    UploadsController,
    PreviewsController,
    TimelineController,
    AssetsController,
    TrashController,
    VisibilityController,
    KindController,
    EditsController,
    FavoriteController,
  ],
  providers: [
    UploadsService,
    VerifyUpload,
    CleanupUploads,
    ProcessBlob,
    ExtractText,
    TextSafetyNet,
    TranscodeVideo,
    RenderEdits,
    BuildPdf,
    PreviewsService,
    TimelineService,
    TimelineCoversService,
    DetailsService,
    DescriptionService,
    ExifToolHost,
    { provide: HEIF_DECODER, useClass: LibheifWasmDecoder },
    { provide: PDF_RENDERER, useFactory: () => new PdfjsRenderer() },
    { provide: OCR_ENGINE, useFactory: () => new TesseractOcr() },
    UploadJobs,
    PurgeService,
    TrashService,
    PurgeExpired,
    VisibilityService,
    KindService,
    EditsService,
    FavoriteService,
  ],
  // The exports module builds ZIPs with the same decoders, and parks objects for the sweep.
  exports: [HEIF_DECODER, ExifToolHost, PurgeService],
})
export class AssetsModule {}
