import { Module } from '@nestjs/common';
import { LinksController } from './links.controller.js';
import { LinksService } from './links.service.js';

/** Links that show an album to friends without an account (A16). */
@Module({
  controllers: [LinksController],
  providers: [LinksService],
})
export class LinksModule {}
