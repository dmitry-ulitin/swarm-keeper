import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/index.js';
import { StorageModule } from '../storage/index.js';
import { MailModule } from '../mail/index.js';
import { AnnounceExport } from './announce-export.js';
import { ArchiveExportsController } from './archive-exports.controller.js';
import { ArchiveExportsService } from './archive-exports.service.js';
import { BuildExport } from './build-export.js';
import { BuildPart } from './build-part.js';
import { DepartedController } from './departed.controller.js';
import { DepartedService } from './departed.service.js';
import { ExportCleanup } from './export-cleanup.js';
import { ExportJobs } from './export-jobs.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

/** ZIP downloads of photos and albums (A10a). Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule, MailModule, AssetsModule],
  controllers: [ExportsController, ArchiveExportsController, DepartedController],
  providers: [
    ExportsService,
    ArchiveExportsService,
    DepartedService,
    BuildExport,
    BuildPart,
    AnnounceExport,
    ExportCleanup,
    ExportJobs,
  ],
})
export class ExportsModule {}
