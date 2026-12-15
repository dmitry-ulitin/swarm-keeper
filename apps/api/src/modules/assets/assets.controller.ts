import { Controller, Get, Param } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors, ref } from './openapi.js';
import { TimelineService } from './timeline.service.js';

/** One asset as the timeline shows it; tiles still processing poll it. */
@ApiTags('assets')
@Controller('assets')
@RequirePermission('asset', 'read')
export class AssetsController {
  constructor(private readonly timeline: TimelineService) {}

  @Get(':id')
  @ApiOperation({ operationId: 'getAsset', summary: 'One asset as the timeline shows it' })
  @ApiOkResponse({ schema: ref('TimelineItem') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.timeline.get(ctx, id);
  }
}
