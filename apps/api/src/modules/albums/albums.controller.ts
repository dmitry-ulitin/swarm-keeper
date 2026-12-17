import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseAlbumInput, parseAlbumPatch } from './album-input.js';
import { AlbumsService } from './albums.service.js';

/** Albums: the family's, and each member's private ones. */
@ApiTags('albums')
@Controller('albums')
export class AlbumsController {
  constructor(private readonly albums: AlbumsService) {}

  @Get()
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'listAlbums', summary: 'The albums the caller sees, newest first' })
  @ApiOkResponse({ schema: ref('AlbumList') })
  list(@Family() ctx: FamilyContext) {
    return this.albums.list(ctx);
  }

  @Post()
  @RequirePermission('album', 'create')
  @ApiOperation({ operationId: 'createAlbum', summary: 'A new album' })
  @ApiBody({ schema: ref('AlbumInput') })
  @ApiCreatedResponse({ schema: ref('Album') })
  @ApiErrors(400, 403)
  create(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.albums.create(ctx, parseAlbumInput(body));
  }

  @Get(':id')
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'getAlbum', summary: 'One album as the caller sees it' })
  @ApiOkResponse({ schema: ref('Album') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.albums.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('album', 'read')
  @ApiOperation({
    operationId: 'updateAlbum',
    summary: 'Rename an album, change who sees it, or pick its cover',
  })
  @ApiBody({ schema: ref('AlbumPatch') })
  @ApiOkResponse({ schema: ref('Album') })
  @ApiErrors(400, 403, 404, 409)
  update(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.albums.update(ctx, id, parseAlbumPatch(body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'deleteAlbum', summary: 'Delete an album; its photos stay' })
  @ApiNoContentResponse()
  @ApiErrors(403, 404)
  async remove(@Family() ctx: FamilyContext, @Param('id') id: string): Promise<void> {
    await this.albums.remove(ctx, id);
  }
}
