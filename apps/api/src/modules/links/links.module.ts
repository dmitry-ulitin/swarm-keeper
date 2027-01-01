import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { GuestController } from './guest.controller.js';
import { GuestService } from './guest.service.js';
import { LinkZipService } from './link-zip.service.js';
import { LinksController } from './links.controller.js';
import { LinksService } from './links.service.js';

/** Links that show an album to friends without an account (A16). */
@Module({
  imports: [StorageModule],
  controllers: [LinksController, GuestController],
  providers: [LinksService, GuestService, LinkZipService],
})
export class LinksModule {}
