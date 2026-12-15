import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../../database/index.js';
import { Family, RequirePermission } from '../../identity/index.js';
import { ApiErrors, ref } from '../openapi.js';
import { parseIds } from './ids-input.js';
import { TrashService } from './trash.service.js';

/** Moving assets to the trash and back. */
@ApiTags('trash')
@Controller()
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Post('assets/delete')
  @HttpCode(200)
  @RequirePermission('asset', 'delete')
  @ApiOperation({
    operationId: 'deleteAssets',
    summary: 'Move assets to the trash, all or none',
  })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('DeleteResult') })
  @ApiErrors(400, 403, 404)
  delete(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.trash.delete(ctx, parseIds(body));
  }

  @Post('assets/restore')
  @HttpCode(200)
  @RequirePermission('asset', 'delete')
  @ApiOperation({ operationId: 'restoreAssets', summary: 'Bring assets back from the trash' })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('RestoreResult') })
  @ApiErrors(400, 403, 404)
  restore(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.trash.restore(ctx, parseIds(body));
  }
}
