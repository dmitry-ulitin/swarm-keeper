import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Redirect,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseEstimateInput, parseExportInput } from './export-input.js';
import { ExportsService } from './exports.service.js';

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

/** ZIP downloads of photos and albums; each one is its requester's alone. */
@ApiTags('exports')
@Controller('exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Post('estimate')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'estimateExport',
    summary: 'How many files and bytes a download would pack, without asking for it',
  })
  @ApiBody({ schema: ref('ExportEstimateInput') })
  @ApiOkResponse({ schema: ref('ExportEstimate') })
  @ApiErrors(400, 404, 422)
  estimate(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.exports.estimate(ctx, parseEstimateInput(body).target);
  }

  @Post()
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'createExport', summary: 'Ask for a ZIP; the worker builds it' })
  @ApiBody({ schema: ref('ExportInput') })
  @ApiCreatedResponse({ schema: ref('Export') })
  @ApiErrors(400, 404, 422, 429)
  create(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.exports.create(ctx, parseExportInput(body));
  }

  @Get()
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'listExports',
    summary: "The caller's downloads that have not expired, newest first",
  })
  @ApiOkResponse({ schema: ref('ExportList') })
  list(@Family() ctx: FamilyContext) {
    return this.exports.list(ctx);
  }

  @Get(':id')
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'getExport', summary: 'One of the caller\'s downloads' })
  @ApiOkResponse({ schema: ref('Export') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.exports.get(ctx, id);
  }

  @Get(':id/file')
  @Redirect()
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'downloadExport',
    summary: 'Redirects to a presigned download of a ready ZIP',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404, 409)
  async file(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.exports.fileUrl(ctx, id);
    res.setHeader('Cache-Control', 'private, no-store');
    return { url, statusCode: 302 };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'deleteExport',
    summary: 'Cancel a download being prepared, or delete one with its ZIP',
  })
  @ApiNoContentResponse()
  @ApiErrors(404)
  async remove(@Family() ctx: FamilyContext, @Param('id') id: string): Promise<void> {
    await this.exports.remove(ctx, id);
  }
}
