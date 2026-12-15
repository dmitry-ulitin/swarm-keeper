import { Controller, Get, Param } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { TimelineService } from './timeline.service.js';

/** One asset as the timeline shows it; tiles still processing poll it. */
@Controller('assets')
@RequirePermission('asset', 'read')
export class AssetsController {
  constructor(private readonly timeline: TimelineService) {}

  @Get(':id')
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.timeline.get(ctx, id);
  }
}
