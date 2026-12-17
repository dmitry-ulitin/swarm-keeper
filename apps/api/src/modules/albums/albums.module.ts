import { Module } from '@nestjs/common';
import { AlbumsController } from './albums.controller.js';
import { AlbumsService } from './albums.service.js';

/** Albums: collections of the archive's photos and videos, the family's or one member's. */
@Module({
  controllers: [AlbumsController],
  providers: [AlbumsService],
})
export class AlbumsModule {}
