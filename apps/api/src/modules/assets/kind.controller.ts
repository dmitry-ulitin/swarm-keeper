import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { KindService, parseKindInput } from './kind.service.js';
import { ApiErrors, ref } from './openapi.js';

/** Whether an asset is a photo in the timeline or a document in Documents. */
@ApiTags('assets')
@Controller()
export class KindController {
  constructor(private readonly kinds: KindService) {}

  @Post('assets/kind')
  @HttpCode(200)
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'setAssetKind',
    summary: 'Make the caller’s own photos documents, or documents photos, all or none',
  })
  @ApiBody({ schema: ref('KindInput') })
  @ApiOkResponse({ schema: ref('KindResult') })
  @ApiErrors(400, 403, 404, 409)
  set(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const { ids, kind } = parseKindInput(body);
    return this.kinds.set(ctx, ids, kind);
  }
}
