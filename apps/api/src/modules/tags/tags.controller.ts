import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, parseIds, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseTagChange, parseTagRename } from './tag-input.js';
import { TagsService } from './tags.service.js';

/** Tags on photos, videos and documents. Who may change them is up to the service. */
@ApiTags('tags')
@Controller()
@RequirePermission('asset', 'read')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get('tags')
  @ApiOperation({
    operationId: 'listTags',
    summary: 'The tags on what the caller sees, most used first',
  })
  @ApiOkResponse({ schema: ref('TagList') })
  list(@Family() ctx: FamilyContext) {
    return this.tags.list(ctx);
  }

  @Post('tags/rename')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'renameTag',
    summary: 'Rename a tag on all the caller sees; a name another tag has merges them',
  })
  @ApiBody({ schema: ref('TagRename') })
  @ApiOkResponse({ schema: ref('TagsRenameResult') })
  @ApiErrors(400, 403, 404)
  rename(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.tags.rename(ctx, parseTagRename(body));
  }

  @Post('assets/tags')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'changeAssetTags',
    summary: 'Add and remove tags on photos and videos: on all of them, or none',
  })
  @ApiBody({ schema: ref('TagChangeInput') })
  @ApiOkResponse({ schema: ref('TagChangeResult') })
  @ApiErrors(400, 403, 404, 409)
  change(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const { ids, add, remove } = parseTagChange(body);
    return this.tags.change(ctx, ids, add, remove);
  }

  @Post('assets/tags/counts')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'countAssetTags',
    summary: 'The tags on these photos and videos; those the caller does not see are left out',
  })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('TagCounts') })
  @ApiErrors(400)
  counts(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.tags.counts(ctx, parseIds(body));
  }
}
