import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, parseIds, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { AlbumAssetsService } from './album-assets.service.js';
import { parseShare } from './album-input.js';

/** The photos and videos in an album. */
@ApiTags('albums')
@Controller('albums/:id/assets')
export class AlbumAssetsController {
  constructor(private readonly contents: AlbumAssetsService) {}

  @Get()
  @RequirePermission('album', 'read')
  @ApiOperation({ operationId: 'getAlbumAssets', summary: 'One page of an album, oldest first' })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 500, default: 200 },
  })
  @ApiOkResponse({ schema: ref('AlbumPage') })
  @ApiErrors(400, 404)
  page(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
  ) {
    return this.contents.page(ctx, id, { cursor, limit });
  }

  @Get(':assetId/neighbors')
  @RequirePermission('album', 'read')
  @ApiOperation({
    operationId: 'getAlbumAssetNeighbors',
    summary: "The photos either side of one in the album's order, and what the caller may do",
  })
  @ApiOkResponse({ schema: ref('AlbumNeighbors') })
  @ApiErrors(404)
  neighbors(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Param('assetId') assetId: string,
  ) {
    return this.contents.neighbors(ctx, id, assetId);
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('album', 'create')
  @ApiOperation({
    operationId: 'addAlbumAssets',
    summary: 'Add photos and videos to an album, all or none',
  })
  @ApiBody({ schema: ref('AddAlbumAssetsInput') })
  @ApiOkResponse({ schema: ref('AddAlbumAssetsResult') })
  @ApiErrors(400, 403, 404, 409)
  add(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.contents.add(ctx, id, parseIds(body), parseShare(body));
  }

  @Post('remove')
  @HttpCode(200)
  @RequirePermission('album', 'read')
  @ApiOperation({
    operationId: 'removeAlbumAssets',
    summary: 'Take photos and videos out of an album, all or none',
  })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('RemoveAlbumAssetsResult') })
  @ApiErrors(400, 403, 404)
  remove(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.contents.remove(ctx, id, parseIds(body));
  }
}
