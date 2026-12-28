import { Controller, Get, Query, Res } from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ApiTimelineFilter, type FilterQuery, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { type FileResponse, sendMap } from './map-file.js';
import { type AreaQuery, MAX_ZOOM } from './map-input.js';
import { MapService } from './map.service.js';

const file = { type: 'string', format: 'binary' };

/** Photos on the map: everything depends only on photos the caller sees. */
@ApiTags('map')
@Controller('map')
@RequirePermission('asset', 'read')
export class MapController {
  constructor(private readonly map: MapService) {}

  @Get('summary')
  @ApiOperation({
    operationId: 'getMapSummary',
    summary: 'How many photos have a place, and where',
  })
  @ApiTimelineFilter()
  @ApiOkResponse({ schema: ref('MapSummary') })
  @ApiErrors(400)
  summary(@Family() ctx: FamilyContext, @Query() query: FilterQuery) {
    return this.map.summary(ctx, query);
  }

  /** The closer the zoom, the smaller the groups. */
  @Get('circles')
  @ApiOperation({
    operationId: 'getMapCircles',
    summary: 'Photos of a part of the map, in groups that do not cover each other',
  })
  @ApiQuery({ name: 'west', schema: { type: 'number', minimum: -180, maximum: 180 } })
  @ApiQuery({ name: 'south', schema: { type: 'number', minimum: -90, maximum: 90 } })
  @ApiQuery({
    name: 'east',
    description: 'Less than `west`: over the 180th meridian',
    schema: { type: 'number', minimum: -180, maximum: 180 },
  })
  @ApiQuery({ name: 'north', schema: { type: 'number', minimum: -90, maximum: 90 } })
  @ApiQuery({
    name: 'zoom',
    description: 'Whole; the world is 512 px wide at 0. The part must fit a large screen at it',
    schema: { type: 'integer', minimum: 0, maximum: MAX_ZOOM },
  })
  @ApiTimelineFilter()
  @ApiOkResponse({ schema: ref('MapCircles') })
  @ApiErrors(400)
  circles(@Family() ctx: FamilyContext, @Query() query: AreaQuery & FilterQuery) {
    return this.map.circles(ctx, query);
  }

  @Get('place')
  @ApiOperation({
    operationId: 'getMapPlace',
    summary: 'What the place of a circle is called; its photos are the timeline’s under `place`',
  })
  @ApiTimelineFilter()
  @ApiOkResponse({ schema: ref('MapPlace') })
  @ApiErrors(400)
  place(@Family() ctx: FamilyContext, @Query() query: FilterQuery) {
    return this.map.place(ctx, query);
  }

  @Get('world.pmtiles')
  @ApiOperation({
    operationId: 'getMapFile',
    summary: 'The map of the world, a PMTiles archive to be read in parts',
  })
  @ApiHeader({ name: 'Range', required: false, schema: { type: 'string' } })
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({ schema: file })
  @ApiResponse({ status: 206, description: 'The part asked for', schema: file })
  @ApiErrors(404, 416)
  file(@Res() res: FileResponse) {
    return sendMap(res);
  }
}
