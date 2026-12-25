import { Controller, Get, Query } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors, ref } from './openapi.js';
import { TimelineService } from './timeline.service.js';

/** The family's photos and videos in time order, for the web and native timelines. */
@ApiTags('timeline')
@Controller('timeline')
@RequirePermission('asset', 'read')
export class TimelineController {
  constructor(private readonly timeline: TimelineService) {}

  /** Newest first, in cursor pages of `limit` (default 200, max 500), of one `month` if given. */
  @Get()
  @ApiOperation({ operationId: 'getTimeline', summary: 'One page of the timeline, newest first' })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 500, default: 200 },
  })
  @ApiQuery({
    name: 'month',
    required: false,
    description: 'Only this month (`YYYY-MM` of `sortAt`)',
    schema: { type: 'string', example: '2024-03' },
  })
  @ApiOkResponse({ schema: ref('TimelinePage') })
  @ApiErrors(400)
  page(
    @Family() ctx: FamilyContext,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
    @Query('month') month: unknown,
  ) {
    return this.timeline.page(ctx, { cursor, limit, month });
  }

  /** Photo and video counts and the sum of proportions per month, newest first. */
  @Get('summary')
  @ApiOperation({ operationId: 'getTimelineSummary', summary: 'Photo and video counts per month' })
  @ApiOkResponse({ schema: ref('TimelineSummary') })
  summary(@Family() ctx: FamilyContext) {
    return this.timeline.summary(ctx);
  }
}
