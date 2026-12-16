import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors, ref } from './openapi.js';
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
  @ApiErrors(400, 403, 404)
  set(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const { ids, visibility } = parseVisibilityInput(body);
    return this.visibility.set(ctx, ids, visibility);
  }
}
