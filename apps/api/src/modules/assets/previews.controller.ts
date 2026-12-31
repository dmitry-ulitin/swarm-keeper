import { BadRequestException, Controller, Get, Param, Query, Redirect, Res } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Family, RequirePermission } from '../identity/index.js';
import { ApiErrors } from './openapi.js';
import { type HeaderResponse, redirect } from './preview-redirect.js';
import { PreviewsService } from './previews.service.js';

/** The video URL lives 6 hours: its redirect is kept for 5. */
const VIDEO_REDIRECT_CACHE = 'private, max-age=18000';
/** A download's redirect carries a per-request file name: never reused. */
const NO_STORE = 'private, no-store';

/**
 * Stable URLs for `<img src>`, `<video src>` and downloads: each answers with a 302 to a short-lived presigned URL,
 * so pages never depend on URL expiry. Any role that can read assets may use them.
 */
@ApiTags('assets')
@Controller('assets')
@RequirePermission('asset', 'read')
export class PreviewsController {
  constructor(private readonly previews: PreviewsService) {}

  /** Timeline thumbnails, by height: `size` 256 (default) or 512. */
  @Get(':id/thumb')
  @Redirect()
  @ApiOperation({
    operationId: 'getAssetThumb',
    summary: 'Redirects to a presigned WebP thumbnail',
  })
  @ApiQuery({
    name: 'size',
    required: false,
    schema: { type: 'string', enum: ['256', '512'], default: '256' },
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned image/webp URL' })
  @ApiErrors(400, 404)
  async thumb(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Query('size') size: unknown,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    if (size !== undefined && size !== '256' && size !== '512') {
      throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'size' } });
    }
    const kind = size === '512' ? 'thumb_512' : 'thumb_256';
    return redirect(res, await this.previews.url(ctx, id, kind));
  }

  /** The viewer's preview, 1440 px on the longest side. */
  @Get(':id/preview')
  @Redirect()
  @ApiOperation({
    operationId: 'getAssetPreview',
    summary: 'Redirects to a presigned WebP preview',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned image/webp URL' })
  @ApiErrors(404)
  async preview(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.previews.url(ctx, id, 'preview_1440'));
  }

  /** The viewer's video: the 720p MP4 rendition, with byte ranges for seeking. */
  @Get(':id/video')
  @Redirect()
  @ApiOperation({
    operationId: 'getAssetVideo',
    summary: 'Redirects to a presigned MP4 rendition of a video',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned video/mp4 URL' })
  @ApiErrors(404)
  async video(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.previews.video(ctx, id), VIDEO_REDIRECT_CACHE);
  }

  /** Downloads the picture as it is shown: turned, when somebody turned it. */
  @Get(':id/file')
  @Redirect()
  @ApiOperation({
    operationId: 'getAssetFile',
    summary: 'Redirects to a presigned download of the file shown: a corrected copy, if any',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404)
  async file(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.previews.file(ctx, id), NO_STORE);
  }

  /** Downloads the original under its original name. */
  @Get(':id/original')
  @Redirect()
  @ApiOperation({
    operationId: 'getAssetOriginal',
    summary: 'Redirects to a presigned download of the original file, as it was uploaded',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiQuery({
    name: 'inline',
    required: false,
    schema: { type: 'string', enum: ['1'] },
    description: 'Open a PDF in the browser instead of downloading it; ignored for other files',
  })
  @ApiErrors(404)
  async original(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Query('inline') inline: unknown,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.previews.original(ctx, id, inline === '1'), NO_STORE);
  }
}
