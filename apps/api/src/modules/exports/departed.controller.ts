import { Controller, Delete, Get, HttpCode, Param, Post, Redirect, Res } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import { ApiErrors, ref } from '../assets/index.js';
import { DepartedService } from './departed.service.js';

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

/**
 * For people who left a family or were removed: a session, but no membership, so there is no
 * `@RequirePermission` here. `DepartedService` checks what the caller may reach.
 */
@ApiTags('departed')
@Controller('departed/:familyId')
export class DepartedController {
  constructor(private readonly departed: DepartedService) {}

  @Get()
  @ApiOperation({
    operationId: 'getDepartedFiles',
    summary: "The caller's private files left in a family they are no longer in",
  })
  @ApiOkResponse({ schema: ref('DepartedFiles') })
  @ApiErrors(404)
  summary(@Session() session: UserSession, @Param('familyId') familyId: string) {
    return this.departed.summary(session.user.id, familyId);
  }

  @Post('export')
  @ApiOperation({ operationId: 'createDepartedExport', summary: 'Ask for those files, in parts' })
  @ApiCreatedResponse({ schema: ref('Export') })
  @ApiErrors(404, 429)
  create(@Session() session: UserSession, @Param('familyId') familyId: string) {
    return this.departed.create(session.user.id, familyId);
  }

  @Delete('export')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'deleteDepartedExport',
    summary: 'Cancel the download being prepared, or delete a finished one',
  })
  @ApiNoContentResponse()
  @ApiErrors(404)
  async remove(
    @Session() session: UserSession,
    @Param('familyId') familyId: string,
  ): Promise<void> {
    await this.departed.remove(session.user.id, familyId);
  }

  @Get('export/parts/:n/file')
  @Redirect()
  @ApiOperation({
    operationId: 'downloadDepartedPart',
    summary: 'Redirects to a presigned download of a ready part',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned URL served as an attachment' })
  @ApiErrors(404, 409)
  async part(
    @Session() session: UserSession,
    @Param('familyId') familyId: string,
    @Param('n') n: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.departed.partUrl(session.user.id, familyId, n);
    res.setHeader('Cache-Control', 'private, no-store');
    return { url, statusCode: 302 };
  }
}
