import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { MAX_NAME, parseText } from './document-input.js';
import { PeopleService } from './people.service.js';

const parseName = (body: unknown) =>
  parseText((body as { name?: unknown } | null)?.name, MAX_NAME, 'name');

/** The family's people: named on documents, not necessarily users. */
@ApiTags('people')
@Controller('people')
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get()
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'listPeople', summary: 'The family’s people, by name' })
  @ApiOkResponse({ schema: ref('PersonList') })
  list(@Family() ctx: FamilyContext) {
    return this.people.list(ctx);
  }

  @Post()
  @RequirePermission('asset', 'create')
  @ApiOperation({ operationId: 'createPerson', summary: 'Add a person' })
  @ApiBody({ schema: ref('PersonInput') })
  @ApiCreatedResponse({ schema: ref('Person') })
  @ApiErrors(400, 403, 409)
  create(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.people.create(ctx, parseName(body));
  }

  @Patch(':id')
  @RequirePermission('asset', 'create')
  @ApiOperation({ operationId: 'renamePerson', summary: 'Rename a person' })
  @ApiBody({ schema: ref('PersonInput') })
  @ApiOkResponse({ schema: ref('Person') })
  @ApiErrors(400, 403, 404, 409)
  rename(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.people.rename(ctx, id, parseName(body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('asset', 'manage')
  @ApiOperation({
    operationId: 'deletePerson',
    summary: 'Delete a person; their documents stay, without them',
  })
  @ApiNoContentResponse()
  @ApiErrors(403, 404)
  async delete(@Family() ctx: FamilyContext, @Param('id') id: string) {
    await this.people.delete(ctx, id);
  }
}
