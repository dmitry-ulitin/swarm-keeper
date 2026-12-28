import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors, ref } from './openapi.js';
import { DescriptionService, parseDescription } from './description.service.js';
import { DetailsService } from './details.service.js';
import { ApiTimelineFilter, type FilterQuery } from './timeline-filter.js';
import { TimelineService } from './timeline.service.js';

/** One asset: as the timeline shows it (tiles still processing poll it), and for the viewer. */
@ApiTags('assets')
@Controller('assets')
@RequirePermission('asset', 'read')
export class AssetsController {
  constructor(
    private readonly timeline: TimelineService,
    private readonly viewer: DetailsService,
    private readonly descriptions: DescriptionService,
  ) {}

  @Get(':id')
  @ApiOperation({ operationId: 'getAsset', summary: 'One asset as the timeline shows it' })
  @ApiOkResponse({ schema: ref('TimelineItem') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.timeline.get(ctx, id);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'describeAsset',
    summary: 'Describe a photo or video, or take its description away',
  })
  @ApiBody({ schema: ref('AssetPatch') })
  @ApiOkResponse({ schema: ref('AssetDetails') })
  @ApiErrors(400, 403, 404)
  describe(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.descriptions.set(ctx, id, parseDescription(body));
  }

  @Get(':id/details')
  @ApiOperation({ operationId: 'getAssetDetails', summary: "The viewer's information panel" })
  @ApiOkResponse({ schema: ref('AssetDetails') })
  @ApiErrors(404)
  details(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.viewer.details(ctx, id);
  }

  @Get(':id/neighbors')
  @ApiOperation({
    operationId: 'getAssetNeighbors',
    summary: 'The assets before (newer) and after (older) one, in timeline order',
  })
  @ApiTimelineFilter()
  @ApiOkResponse({ schema: ref('AssetNeighbors') })
  @ApiErrors(400, 404)
  neighbors(@Family() ctx: FamilyContext, @Param('id') id: string, @Query() query: FilterQuery) {
    return this.viewer.neighbors(ctx, id, query);
  }
}
