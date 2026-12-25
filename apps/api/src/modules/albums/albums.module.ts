import { Module } from '@nestjs/common';
import { AlbumAssetsController } from './album-assets.controller.js';
import { AlbumAssetsService } from './album-assets.service.js';
import { AlbumsController } from './albums.controller.js';
import { AlbumsService } from './albums.service.js';
import { ShownController } from './shown.controller.js';
import { ShownService } from './shown.service.js';

/** Albums: collections of the archive's photos and videos, the family's or one member's. */
@Module({
  controllers: [AlbumsController, AlbumAssetsController, ShownController],
  providers: [AlbumsService, AlbumAssetsService, ShownService],
})
export class AlbumsModule {}
