import { Controller, Get, Param, Query, Redirect, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, type HeaderResponse, redirect, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { FacesService } from './faces.service.js';
import {
  DEFAULT_GROUPS,
  DEFAULT_GROUP_FACES,
  MAX_GROUPS,
  MAX_GROUP_FACES,
  parseFacesQuery,
  parseGroupsQuery,
  parseKey,
} from './group-input.js';
import { GroupsService } from './groups.service.js';

/** Faces on photos: everything depends only on photos the caller sees. */
@ApiTags('faces')
@Controller()
@RequirePermission('asset', 'read')
export class FacesController {
  constructor(
    private readonly groups: GroupsService,
    private readonly faces: FacesService,
  ) {}

  @Get('faces/groups')
  @ApiOperation({
    operationId: 'listFaceGroups',
    summary: 'New faces: suggestions first, then nameless groups, the largest first',
    description:
      'When paging, keep the `asOf` of the first page and send that one with answers: a later page may know of faces the first did not show.',
  })
  @ApiQuery({
    name: 'rare',
    required: false,
    schema: { type: 'string', enum: ['true', 'false'], default: 'false' },
    description: '`true`: only nameless groups of one or two faces, which are left out otherwise',
  })
  @ApiQuery({
    name: 'person',
    required: false,
    schema: { type: 'string', format: 'uuid' },
    description: 'Only the suggestion of this person',
  })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_GROUPS, default: DEFAULT_GROUPS },
  })
  @ApiOkResponse({ schema: ref('FaceGroupPage') })
  @ApiErrors(400)
  list(@Family() ctx: FamilyContext, @Query() query: Record<string, unknown>) {
    return this.groups.list(ctx, parseGroupsQuery(query));
  }

  @Get('faces/groups/:key/faces')
  @ApiOperation({
    operationId: 'listGroupFaces',
    summary: 'All faces of a group, the best first',
  })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_GROUP_FACES, default: DEFAULT_GROUP_FACES },
  })
  @ApiOkResponse({ schema: ref('GroupFacePage') })
  @ApiErrors(400, 404)
  groupFaces(
    @Family() ctx: FamilyContext,
    @Param('key') key: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.groups.faces(ctx, parseKey(key), parseFacesQuery(query));
  }

  /** A stable URL for `<img src>`, as the previews have. */
  @Get('faces/:id/picture')
  @Redirect()
  @ApiOperation({
    operationId: 'getFacePicture',
    summary: 'Redirects to a presigned WebP picture of a face',
  })
  @ApiResponse({ status: 302, description: 'Redirect to a presigned image/webp URL' })
  @ApiErrors(404)
  async picture(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<{ url: string; statusCode: number }> {
    return redirect(res, await this.faces.picture(ctx, id));
  }

  @Get('assets/:id/faces')
  @ApiOperation({
    operationId: 'listAssetFaces',
    summary: 'The faces on a photo, left to right',
  })
  @ApiOkResponse({ schema: ref('PhotoFaces') })
  @ApiErrors(404)
  ofPhoto(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.faces.ofPhoto(ctx, id);
  }
}
