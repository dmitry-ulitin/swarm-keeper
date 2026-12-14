import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { UploadsController } from './uploads.controller.js';
import { UploadsService } from './uploads.service.js';

/** Files of the archive: uploads, verification and (later) assets. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  controllers: [UploadsController],
  providers: [UploadsService],
})
export class AssetsModule {}
