import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, parseIds, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { PhotoPlaceService } from './photo-place.service.js';
import { parsePlaceChanges, parsePoint, parseTownName } from './place-input.js';

/** Places given by hand. Who may give one is up to the service. */
@ApiTags('map')
@Controller()
@RequirePermission('asset', 'read')
export class PhotoPlaceController {
  constructor(private readonly places: PhotoPlaceService) {}

  @Get('map/towns')
  @ApiOperation({
    operationId: 'findTowns',
    summary: 'Towns of the world by the beginning of a name: called exactly so first, then large',
  })
  @ApiQuery({ name: 'q', schema: { type: 'string', minLength: 1, maxLength: 100 } })
  @ApiOkResponse({ schema: ref('TownList') })
  @ApiErrors(400)
  towns(@Family() ctx: FamilyContext, @Query('q') q: unknown) {
    return this.places.towns(ctx, parseTownName(q));
  }

  @Get('map/name')
  @ApiOperation({
    operationId: 'namePoint',
    summary: 'What a photo taken at this point would be said to be taken in',
  })
  @ApiQuery({ name: 'latitude', schema: { type: 'number', minimum: -90, maximum: 90 } })
  @ApiQuery({ name: 'longitude', schema: { type: 'number', minimum: -180, maximum: 180 } })
  @ApiOkResponse({ schema: ref('PlaceNames') })
  @ApiErrors(400)
  name(@Family() ctx: FamilyContext, @Query() query: { latitude?: unknown; longitude?: unknown }) {
    return this.places.name(ctx, parsePoint(query));
  }

  @Post('assets/place/summary')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'getAssetsPlaceSummary',
    summary: 'How many of these photos have a place, and the places of others of the same day',
  })
  @ApiBody({ schema: ref('IdsInput') })
  @ApiOkResponse({ schema: ref('AssetsPlaceSummary') })
  @ApiErrors(400)
  summary(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.places.summary(ctx, parseIds(body));
  }

  @Post('assets/place')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'changeAssetsPlace',
    summary: 'Give photos and videos a place, or take it away: all of them, or none',
  })
  @ApiBody({ schema: ref('PlaceChangeInput') })
  @ApiOkResponse({ schema: ref('PlaceChangeResult') })
  @ApiErrors(400, 403, 404)
  change(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const { changes, onlyMissing } = parsePlaceChanges(body);
    return this.places.change(ctx, changes, onlyMissing);
  }
}
