import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { ShownService } from './shown.service.js';

/** What the family already sees, for whoever is about to invite somebody into it. */
@ApiTags('family')
@Controller('family/shown')
export class ShownController {
  constructor(private readonly shown: ShownService) {}

  @Get()
  @RequirePermission('invitation', 'create')
  @ApiOperation({
    operationId: 'getShownToFamily',
    summary: 'How much of the archive everyone in the family sees',
  })
  @ApiOkResponse({ schema: ref('Shown') })
  @ApiErrors(403)
  count(@Family() ctx: FamilyContext) {
    return this.shown.count(ctx);
  }

  @Post('hide')
  @HttpCode(200)
  @RequirePermission('invitation', 'create')
  @ApiOperation({
    operationId: 'hideShownFromFamily',
    summary: 'Make the caller’s own shown items private, while they are alone in the family',
  })
  @ApiOkResponse({ schema: ref('Shown') })
  @ApiErrors(403, 409)
  hide(@Family() ctx: FamilyContext) {
    return this.shown.hide(ctx);
  }
}
