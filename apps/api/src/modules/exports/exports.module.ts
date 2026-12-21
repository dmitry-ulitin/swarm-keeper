import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

/** ZIP downloads of photos and albums (A10a). Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  controllers: [ExportsController],
  providers: [ExportsService],
})
export class ExportsModule {}
