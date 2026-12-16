import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family } from './family-context.js';
import { MembersService, parseRole } from './members.service.js';
import { ApiErrors, ref } from './openapi.js';
import { RequirePermission } from './require-permission.js';

/** The family's members: roles, removal, leaving (A6c). */
@ApiTags('family')
@Controller('family')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Post('members/:memberId/role')
  @HttpCode(200)
  @RequirePermission('member', 'update')
  @ApiOperation({ operationId: 'setMemberRole', summary: 'Change a member’s role' })
  @ApiBody({ schema: ref('MemberRoleInput') })
  @ApiOkResponse({ schema: ref('MemberRoleResult') })
  @ApiErrors(400, 403, 404, 409)
  setRole(
    @Family() ctx: FamilyContext,
    @Param('memberId') memberId: string,
    @Body() body: unknown,
  ) {
    return this.members.setRole(ctx, memberId, parseRole(body));
  }

  @Delete('members/:memberId')
  @HttpCode(200)
  @RequirePermission('member', 'delete')
  @ApiOperation({
    operationId: 'removeMember',
    summary: 'Remove a member; their private files are erased after the trash’s 30 days',
  })
  @ApiOkResponse({ schema: ref('MemberRemoved') })
  @ApiErrors(403, 404, 409)
  remove(@Family() ctx: FamilyContext, @Param('memberId') memberId: string) {
    return this.members.remove(ctx, memberId);
  }
}
