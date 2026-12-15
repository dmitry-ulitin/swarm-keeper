import { Controller, Get, Query } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { TimelineService } from './timeline.service.js';

/** The family's photos and videos in time order, for the web and native timelines. */
@Controller('timeline')
@RequirePermission('asset', 'read')
export class TimelineController {
  constructor(private readonly timeline: TimelineService) {}

  /** Newest first, in cursor pages of `limit` (default 200, max 500). */
  @Get()
  page(
    @Family() ctx: FamilyContext,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
  ) {
    return this.timeline.page(ctx, { cursor, limit });
  }

  /** Photo and video counts per month, newest first. */
  @Get('summary')
  summary(@Family() ctx: FamilyContext) {
    return this.timeline.summary(ctx);
  }
}
