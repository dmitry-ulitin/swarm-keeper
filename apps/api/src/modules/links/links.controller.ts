import { Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { LinksService } from './links.service.js';

/** The link of an album, for its family: who may open and close it the service decides. */
@ApiTags('links')
@Controller('albums/:id/link')
export class LinksController {
  constructor(private readonly links: LinksService) {}

  @Get()
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'getAlbumLink', summary: 'The open link of an album' })
  @ApiOkResponse({ schema: ref('AlbumLink') })
  @ApiErrors(403, 404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.links.get(ctx, id);
  }

  @Post()
  @RequirePermission('album', 'read')
  @ApiOperation({
    operationId: 'openAlbumLink',
    summary: 'Open an album by a link; one already open keeps its link',
  })
  @ApiCreatedResponse({ schema: ref('AlbumLink') })
  @ApiErrors(403, 404)
  open(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.links.open(ctx, id);
  }

  @Post('replace')
  @HttpCode(200)
  @RequirePermission('album', 'read')
  @ApiOperation({
    operationId: 'replaceAlbumLink',
    summary: 'A new link in place of the open one, which stops working',
  })
  @ApiOkResponse({ schema: ref('AlbumLink') })
  @ApiErrors(403, 404)
  replace(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.links.replace(ctx, id);
  }

  @Delete()
  @HttpCode(204)
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'closeAlbumLink', summary: 'Close the link of an album' })
  @ApiNoContentResponse()
  @ApiErrors(403, 404)
  async close(@Family() ctx: FamilyContext, @Param('id') id: string): Promise<void> {
    await this.links.close(ctx, id);
  }
}
