import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { EditsService } from './edits.service.js';
import { ApiErrors, ref } from './openapi.js';
import { parseTurn } from './picture-edits.js';

/** Corrections of a picture: turning it. The uploaded file is never changed. */
@ApiTags('assets')
@Controller('assets')
@RequirePermission('asset', 'read')
export class EditsController {
  constructor(private readonly edits: EditsService) {}

  @Get(':id/edits')
  @ApiOperation({
    operationId: 'getAssetEdits',
    summary: 'How a picture is turned; asked again while a turned copy is being made',
  })
  @ApiOkResponse({ schema: ref('Edits') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.edits.get(ctx, id);
  }

  @Put(':id/edits')
  @ApiOperation({
    operationId: 'setAssetEdits',
    summary: 'Turn a photo or an image document for everyone who sees it',
  })
  @ApiBody({ schema: ref('EditsInput') })
  @ApiOkResponse({ schema: ref('Edits') })
  @ApiErrors(400, 403, 404, 409)
  set(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.edits.set(ctx, id, parseTurn(body));
  }
}
