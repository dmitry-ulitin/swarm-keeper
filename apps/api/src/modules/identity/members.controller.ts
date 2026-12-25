import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { Family } from './family-context.js';
import { MembersService, parseFamilyName, parseRole } from './members.service.js';
import { ApiErrors, ref } from './openapi.js';
import { RequirePermission } from './require-permission.js';

/** The family: its name, its members, roles, removal, leaving. */
@ApiTags('family')
@Controller('family')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Patch()
  @RequirePermission('organization', 'update')
  @ApiOperation({ operationId: 'renameFamily', summary: 'Rename the active family' })
  @ApiBody({ schema: ref('FamilyNameInput') })
  @ApiOkResponse({ schema: ref('FamilyName') })
  @ApiErrors(400, 403)
  rename(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.members.rename(ctx, parseFamilyName(body));
  }

  @Get('members')
  // Every role may see who is in the family.
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'listFamilyMembers',
    summary: 'The family’s members, with birthdays as month and day',
  })
  @ApiOkResponse({ schema: { type: 'array', items: ref('FamilyMember') } })
  @ApiErrors(403)
  list(@Family() ctx: FamilyContext) {
    return this.members.list(ctx);
  }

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

  @Post('newcomers/seen')
  @HttpCode(204)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'markNewcomersSeen',
    summary: 'The caller has read who joined the family they were alone in',
  })
  @ApiNoContentResponse({ description: 'Read' })
  @ApiErrors(403)
  newcomersSeen(@Family() ctx: FamilyContext): Promise<void> {
    return this.members.newcomersSeen(ctx);
  }

  @Post('leave')
  @HttpCode(200)
  // Anyone in the family may leave: `asset:read` is every role's, and is no admin action.
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'leaveFamily',
    summary: 'Leave the active family; private files are erased after the trash’s 30 days',
  })
  @ApiOkResponse({ schema: ref('LeaveResult') })
  @ApiErrors(403, 409)
  leave(@Family() ctx: FamilyContext) {
    return this.members.leave(ctx);
  }

  @Get('leave-preview')
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'getLeavePreview',
    summary: 'What leaving would mean for the caller’s own files',
  })
  @ApiOkResponse({ schema: ref('LeavePreview') })
  @ApiErrors(403)
  leavePreview(@Family() ctx: FamilyContext) {
    return this.members.leavePreview(ctx);
  }
}
