import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/index.js';
import { StorageModule } from '../storage/index.js';
import { BuildLinkZip } from './build-link-zip.js';
import { GuestController } from './guest.controller.js';
import { GuestService } from './guest.service.js';
import { LinkJobs } from './link-jobs.js';
import { LinkZipCleanup } from './link-zip-cleanup.js';
import { LinkZipService } from './link-zip.service.js';
import { LinksController } from './links.controller.js';
import { LinksService } from './links.service.js';

/** Links that show an album to friends without an account (A16). Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule, AssetsModule],
  controllers: [LinksController, GuestController],
  providers: [LinksService, GuestService, LinkZipService, BuildLinkZip, LinkZipCleanup, LinkJobs],
})
export class LinksModule {}
