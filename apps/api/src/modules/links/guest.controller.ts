import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Redirect,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { ApiErrors, type HeaderResponse, redirect, ref } from '../assets/index.js';
import { GuestHeaders } from './guest-headers.js';
import { GuestService } from './guest.service.js';
import { LinkZipService } from './link-zip.service.js';

/** The video URL lives 6 hours: its redirect is kept for 5. */
const VIDEO_REDIRECT_CACHE = 'private, max-age=18000';
/** A download's redirect carries a per-request file name: never reused. */
const NO_STORE = 'private, no-store';

/**
 * The album of a link, for friends without an account: the secret in the path is all that is
 * asked for, and a session changes nothing.
 */
@ApiTags('links')
@Controller('links/:secret')
@AllowAnonymous()
@UseInterceptors(GuestHeaders)
export class GuestController {
  constructor(
    private readonly guests: GuestService,
    private readonly zips: LinkZipService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'getSharedAlbum',
    summary: 'The album of a link',
    security: [],
  })
  @ApiOkResponse({ schema: ref('GuestAlbum') })
  @ApiErrors(404)
  album(@Param('secret') secret: string) {
    return this.guests.album(secret);
  }

  @Get('items')
  @ApiOperation({
    operationId: 'listSharedItems',
    summary: 'The photos and videos of a shared album, oldest first',
    security: [],
  })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer' } })
  @ApiOkResponse({ schema: ref('GuestPage') })
  @ApiErrors(400, 404)
  items(
    @Param('secret') secret: string,
    @Query('cursor') cursor: unknown,
    @Query('limit') limit: unknown,
  ) {
    return this.guests.items(secret, { cursor, limit });
  }

  @Get('items/:id')
  @ApiOperation({
    operationId: 'getSharedItem',
    summary: 'One item of a shared album and its neighbours',
    security: [],
  })
  @ApiOkResponse({ schema: ref('GuestView') })
  @ApiErrors(404)
  item(@Param('secret') secret: string, @Param('id') id: string) {
    return this.guests.item(secret, id);
  }

  @Get('items/:id/thumb')
  @Redirect()
  @ApiOperation({
    operationId: 'getSharedItemThumb',
    summary: 'Redirects to a presigned WebP thumbnail',
    security: [],
  })
  @ApiQuery({
    name: 'size',
    required: false,
    schema: { type: 'string', enum: ['256', '512'], default: '256' },
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned image/webp URL' })
  @ApiErrors(400, 404)
  async thumb(
    @Param('secret') secret: string,
    @Param('id') id: string,
    @Query('size') size: unknown,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    if (size !== undefined && size !== '256' && size !== '512') {
      throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'size' } });
    }
    const kind = size === '512' ? 'thumb_512' : 'thumb_256';
    return redirect(res, await this.guests.picture(secret, id, kind));
  }

  @Get('items/:id/preview')
  @Redirect()
  @ApiOperation({
    operationId: 'getSharedItemPreview',
    summary: 'Redirects to a presigned WebP preview',
    security: [],
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned image/webp URL' })
  @ApiErrors(404)
  async preview(
    @Param('secret') secret: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.guests.picture(secret, id, 'preview_1440'));
  }

  @Get('items/:id/video')
  @Redirect()
  @ApiOperation({
    operationId: 'getSharedItemVideo',
    summary: 'Redirects to a presigned MP4 rendition of a video',
    security: [],
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned video/mp4 URL' })
  @ApiErrors(404)
  async video(
    @Param('secret') secret: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.guests.video(secret, id), VIDEO_REDIRECT_CACHE);
  }

  @Get('items/:id/file')
  @Redirect()
  @ApiOperation({
    operationId: 'getSharedItemFile',
    summary: 'Redirects to a presigned download of the file shown',
    security: [],
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404)
  async file(
    @Param('secret') secret: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.guests.file(secret, id), NO_STORE);
  }

  @Post('zip')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'prepareSharedZip',
    summary: 'Asks for the ZIP of the whole shared album, which all friends share',
    security: [],
  })
  @ApiOkResponse({ schema: ref('GuestZip') })
  @ApiErrors(404, 422)
  prepareZip(@Param('secret') secret: string) {
    return this.zips.prepare(secret);
  }

  @Get('zip/:zipId')
  @ApiOperation({
    operationId: 'getSharedZip',
    summary: 'How far the ZIP of a shared album is',
    security: [],
  })
  @ApiOkResponse({ schema: ref('GuestZip') })
  @ApiErrors(404)
  zip(@Param('secret') secret: string, @Param('zipId') zipId: string) {
    return this.zips.get(secret, zipId);
  }

  @Get('zip/:zipId/file')
  @Redirect()
  @ApiOperation({
    operationId: 'getSharedZipFile',
    summary: 'Redirects to a presigned download of the ZIP of a shared album',
    security: [],
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404, 409)
  async zipFile(
    @Param('secret') secret: string,
    @Param('zipId') zipId: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.zips.fileUrl(secret, zipId), NO_STORE);
  }
}
