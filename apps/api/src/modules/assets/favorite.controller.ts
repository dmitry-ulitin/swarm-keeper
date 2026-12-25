import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { FavoriteService, parseFavoriteInput } from './favorite.service.js';
import { ApiErrors, ref } from './openapi.js';

/** The caller's own favorites: every role marks what it sees. */
@ApiTags('assets')
@Controller()
export class FavoriteController {
  constructor(private readonly favorites: FavoriteService) {}

  @Post('assets/favorite')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'setAssetFavorite',
    summary: 'Mark photos and videos as the caller’s own favorites, or take the marks off',
  })
  @ApiBody({ schema: ref('FavoriteInput') })
  @ApiOkResponse({ schema: ref('FavoriteResult') })
  @ApiErrors(400, 403, 404)
  set(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const { ids, favorite } = parseFavoriteInput(body);
    return this.favorites.set(ctx, ids, favorite);
  }
}
