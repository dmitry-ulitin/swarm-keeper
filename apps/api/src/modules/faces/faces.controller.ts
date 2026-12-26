import { Body, Controller, Get, HttpCode, Param, Post, Query, Redirect, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, type HeaderResponse, redirect, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parsePersonChoice } from '../people/index.js';
import { AnswersService } from './answers.service.js';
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
import { parseBox, parseRefused, parseTarget } from './target-input.js';

/** Faces on photos: everything depends only on photos the caller sees. */
@ApiTags('faces')
@Controller()
@RequirePermission('asset', 'read')
export class FacesController {
  constructor(
    private readonly groups: GroupsService,
    private readonly faces: FacesService,
    private readonly answers: AnswersService,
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

  @Post('faces/name')
  @HttpCode(200)
  @RequirePermission('face', 'name')
  @ApiOperation({
    operationId: 'nameFaces',
    summary: 'Say who faces are, by a card or by a name',
    description:
      'Only faces nobody named: others keep their name and are not counted. A name nobody has makes a card. `except` are not this person and are never suggested to be. Nothing left to name: `409 FACES_GONE`.',
  })
  @ApiBody({ schema: { allOf: [ref('FaceTarget'), ref('PersonChoice')] } })
  @ApiOkResponse({ schema: ref('FaceAnswer') })
  @ApiErrors(400, 403, 404, 409)
  name(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.answers.name(ctx, parseTarget(body), parsePersonChoice(body));
  }

  @Post('faces/refuse')
  @HttpCode(200)
  @RequirePermission('face', 'name')
  @ApiOperation({
    operationId: 'refuseFaces',
    summary: 'Say that faces are not this person, named or suggested',
    description:
      'A suggestion refused as a group (`p:<personId>`) becomes a nameless group: `key` and `asOf` are what to name it with. Faces given by id wait to be grouped, and both are null.',
  })
  @ApiBody({ schema: { allOf: [ref('FaceTarget'), ref('RefusedPerson')] } })
  @ApiOkResponse({ schema: ref('RefuseAnswer') })
  @ApiErrors(400, 403, 409)
  refuse(@Family() ctx: FamilyContext, @Body() body: unknown) {
    const target = parseTarget(body);
    return this.answers.refuse(ctx, target, parseRefused(body, target));
  }

  @Post('faces/delete')
  @HttpCode(200)
  // The service lets a viewer delete frames they drew and faces on photos of their own.
  @RequirePermission('face', 'name')
  @ApiOperation({
    operationId: 'deleteFaces',
    summary: 'Take faces off their photos, for everybody; all or nothing',
  })
  @ApiBody({ schema: ref('FaceTarget') })
  @ApiOkResponse({ schema: ref('FaceAnswer') })
  @ApiErrors(400, 403, 409)
  delete(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.answers.delete(ctx, parseTarget(body));
  }

  @Post('faces/actions/:id/undo')
  @HttpCode(204)
  @RequirePermission('face', 'name')
  @ApiOperation({
    operationId: 'undoFaceAction',
    summary: 'Take back one’s own answer about faces, once, within an hour',
  })
  @ApiNoContentResponse()
  @ApiErrors(403, 404)
  async undo(@Family() ctx: FamilyContext, @Param('id') id: string) {
    await this.answers.undo(ctx, id);
  }

  @Post('assets/:id/faces')
  @RequirePermission('face', 'name')
  @ApiOperation({ operationId: 'markFace', summary: 'Mark a person on a photo by hand' })
  @ApiBody({ schema: { allOf: [ref('FaceBox'), ref('PersonChoice')] } })
  @ApiCreatedResponse({ schema: ref('MarkedFace') })
  @ApiErrors(400, 403, 404)
  mark(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.answers.mark(ctx, id, parseBox(body), parsePersonChoice(body));
  }
}
