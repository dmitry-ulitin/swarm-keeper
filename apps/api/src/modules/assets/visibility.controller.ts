import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors, ref } from './openapi.js';
import { parseIds } from './trash/ids-input.js';
import { VisibilityService, parseVisibilityInput } from './visibility.service.js';

/** Who sees an asset: its owner only, or the whole family. */
@ApiTags('assets')
@Controller()
export class VisibilityController {
  constructor(private readonly visibility: VisibilityService) {}

  @Post('assets/visibility')
  @HttpCode(200)
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'setAssetVisibility',
    summary: 'Change who sees the caller’s own assets, all or none',
  })
  @ApiBody({ schema: ref('VisibilityInput') })
  @ApiOkResponse({ schema: ref('VisibilityResult') })
  @ApiErrors(400, 403, 404, 409)
  set(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.visibility.set(ctx, parseVisibilityInput(body));
  }

  @Post('assets/family-albums')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'getFamilyAlbumsOfAssets',
    summary: 'The family albums that the caller’s own photos would leave when made private',
  })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('FamilyAlbumsOfAssets') })
  @ApiErrors(400)
  albums(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.visibility.albumsOf(ctx, parseIds(body));
  }
}
