import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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

  @Get('trash')
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'getTrash', summary: "The caller's trash, newest deletion first" })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 500 },
  })
  @ApiOkResponse({ schema: ref('TrashPage') })
  @ApiErrors(400)
  page(
    @Family() ctx: FamilyContext,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.trash.page(ctx, { cursor, limit });
  }

  @Post('trash/purge')
  @HttpCode(200)
  @RequirePermission('archive', 'purge-trash')
  @ApiOperation({ operationId: 'purgeTrash', summary: 'Delete items of the trash for good' })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('PurgeResult') })
  @ApiErrors(400, 403, 404)
  purge(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.trash.purge(ctx, parseIds(body));
  }

  @Post('trash/empty')
  @HttpCode(200)
  @RequirePermission('archive', 'purge-trash')
  @ApiOperation({
    operationId: 'emptyTrash',
    summary: "Delete everything in the caller's trash for good",
  })
  @ApiOkResponse({ schema: ref('EmptyResult') })
  @ApiErrors(403)
  empty(@Family() ctx: FamilyContext) {
    return this.trash.empty(ctx);
  }
}
