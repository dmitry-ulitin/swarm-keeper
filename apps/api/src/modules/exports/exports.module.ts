import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/index.js';
import { StorageModule } from '../storage/index.js';
import { ArchiveExportsController } from './archive-exports.controller.js';
import { ArchiveExportsService } from './archive-exports.service.js';
import { BuildExport } from './build-export.js';
import { ExportCleanup } from './export-cleanup.js';
import { ExportJobs } from './export-jobs.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

/** ZIP downloads of photos and albums (A10a). Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule, AssetsModule],
  controllers: [ExportsController, ArchiveExportsController],
  providers: [ExportsService, ArchiveExportsService, BuildExport, ExportCleanup, ExportJobs],
})
export class ExportsModule {}
