import { Controller, Get, HttpCode, Param, Post, Redirect, Res } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { ArchiveExportsService } from './archive-exports.service.js';

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

/** Archive exports: everything of one's own, or the family's, in parts with metadata. */
@ApiTags('exports')
@Controller('exports')
export class ArchiveExportsController {
  constructor(private readonly archives: ArchiveExportsService) {}

  @Post('mine/estimate')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'estimateMyArchive',
    summary: "How many files, bytes and parts the caller's own archive would be",
  })
  @ApiOkResponse({ schema: ref('ArchiveEstimate') })
  @ApiErrors(422)
  estimateMine(@Family() ctx: FamilyContext) {
    return this.archives.estimate(ctx, 'mine');
  }

  @Post('mine')
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'createMyArchive',
    summary: "Ask for all the caller's own files, in parts; an email says when they are ready",
  })
  @ApiCreatedResponse({ schema: ref('Export') })
  @ApiErrors(422, 429)
  createMine(@Family() ctx: FamilyContext) {
    return this.archives.create(ctx, 'mine');
  }

  @Post('family/estimate')
  @HttpCode(200)
  @RequirePermission('archive', 'export')
  @ApiOperation({
    operationId: 'estimateFamilyArchive',
    summary: "How many files, bytes and parts the family's archive would be",
  })
  @ApiOkResponse({ schema: ref('ArchiveEstimate') })
  @ApiErrors(422)
  estimateFamily(@Family() ctx: FamilyContext) {
    return this.archives.estimate(ctx, 'family');
  }

  @Post('family')
  @RequirePermission('archive', 'export')
  @ApiOperation({
    operationId: 'createFamilyArchive',
    summary: "Ask for the family's files and the caller's own private ones, in parts",
  })
  @ApiCreatedResponse({ schema: ref('Export') })
  @ApiErrors(422, 429)
  createFamily(@Family() ctx: FamilyContext) {
    return this.archives.create(ctx, 'family');
  }

  @Get(':id/parts/:n/file')
  @Redirect()
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'downloadExportPart',
    summary: 'Redirects to a presigned download of a ready part of an archive export',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404, 409)
  async part(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Param('n') n: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.archives.partUrl(ctx, id, n);
    res.setHeader('Cache-Control', 'private, no-store');
    return { url, statusCode: 302 };
  }
}
