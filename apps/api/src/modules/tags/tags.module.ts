import { Module } from '@nestjs/common';
import { TagsController } from './tags.controller.js';
import { TagsService } from './tags.service.js';

/** The family's tags, the same on photos, videos and documents. */
@Module({
  controllers: [TagsController],
  providers: [TagsService],
})
export class TagsModule {}
