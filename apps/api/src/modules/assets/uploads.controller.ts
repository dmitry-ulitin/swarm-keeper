import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { FamilyContext } from '../../database/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseUploadInput } from './upload-input.js';
import { type InitResult, type StatusResult, UploadsService } from './uploads.service.js';

/** The part of the Express response the controller uses. */
interface StatusResponse {
  status(code: number): unknown;
}

/** Upload protocol routes; every one needs `asset:create` in the active family. */
@Controller('uploads')
@RequirePermission('asset', 'create')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  /** 200 with `exists`, or 201 with presigned URLs for a new upload. */
  @Post()
  async init(
    @Family() ctx: FamilyContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: StatusResponse,
  ): Promise<InitResult> {
    const result = await this.uploads.init(ctx, parseUploadInput(body, this.uploads.maxBytes));
    res.status(result.status === 'exists' ? 200 : 201);
    return result;
  }

  @Post(':id/parts')
  @HttpCode(200)
  parts(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.uploads.parts(ctx, id, (body as { partNumbers?: unknown } | null)?.partNumbers);
  }

  /** 202 when verification was queued now; 200 with the current status after that. */
  @Post(':id/complete')
  async complete(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: StatusResponse,
  ): Promise<StatusResult> {
    const { queued, result } = await this.uploads.complete(
      ctx,
      id,
      (body as { parts?: unknown } | null)?.parts,
    );
    res.status(queued ? 202 : 200);
    return result;
  }

  @Get(':id')
  status(@Family() ctx: FamilyContext, @Param('id') id: string): Promise<StatusResult> {
    return this.uploads.status(ctx, id);
  }
}
