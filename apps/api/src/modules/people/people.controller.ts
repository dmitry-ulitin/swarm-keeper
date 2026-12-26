import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import {
  MAX_QUERY,
  parseCardPatch,
  parseFaceId,
  parseNewCard,
  parseQuery,
  parseUserId,
} from './card-input.js';
import { PeopleService } from './people.service.js';

/** The family's people and their cards; not necessarily users. */
@ApiTags('people')
@Controller('people')
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get()
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'listPeople', summary: 'The family’s people, by name' })
  @ApiQuery({
    name: 'q',
    required: false,
    schema: { type: 'string', maxLength: MAX_QUERY },
    description: 'Words of the names, contacts and labels, or a phone however it is written',
  })
  @ApiOkResponse({ schema: ref('PersonList') })
  @ApiErrors(400)
  list(@Family() ctx: FamilyContext, @Query('q') q?: unknown) {
    return this.people.list(ctx, parseQuery(q));
  }

  @Get(':id')
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'getPerson', summary: 'A person’s card' })
  @ApiOkResponse({ schema: ref('PersonCard') })
  @ApiErrors(403, 404)
  card(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.people.card(ctx, id);
  }

  @Post()
  @RequirePermission('asset', 'create')
  @ApiOperation({ operationId: 'createPerson', summary: 'Add a person' })
  @ApiBody({ schema: ref('NewPersonInput') })
  @ApiCreatedResponse({ schema: ref('PersonCard') })
  @ApiErrors(400, 403, 409)
  create(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.people.create(ctx, parseNewCard(body));
  }

  @Patch(':id')
  // The service lets those who upload change any card, and a viewer their own.
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'updatePerson', summary: 'Change a person’s card' })
  @ApiBody({ schema: ref('PersonInput') })
  @ApiOkResponse({ schema: ref('PersonCard') })
  @ApiErrors(400, 403, 404, 409)
  update(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.people.update(ctx, id, parseCardPatch(body));
  }

  @Put(':id/face')
  // As changing the card: the service lets a viewer choose on their own.
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'setPersonFace',
    summary: 'Choose the face shown for a person; null leaves it to the archive',
    description:
      'The face must be named as them on a photo the caller sees. The card answered shows another one while the chosen one has no picture yet.',
  })
  @ApiBody({ schema: ref('PersonFaceInput') })
  @ApiOkResponse({ schema: ref('PersonCard') })
  @ApiErrors(400, 403, 404)
  setFace(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.people.setFace(ctx, id, parseFaceId(body));
  }

  @Put(':id/account')
  @RequirePermission('member', 'update')
  @ApiOperation({
    operationId: 'setPersonAccount',
    summary: 'Say whose card it is; two members exchange cards',
  })
  @ApiBody({ schema: ref('PersonAccountInput') })
  @ApiOkResponse({ schema: ref('PersonCard') })
  @ApiErrors(400, 403, 404)
  setAccount(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.people.setAccount(ctx, id, parseUserId(body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('asset', 'manage')
  @ApiOperation({
    operationId: 'deletePerson',
    summary: 'Delete a person; their documents and photos stay, without them',
  })
  @ApiNoContentResponse()
  @ApiErrors(403, 404, 409)
  async delete(@Family() ctx: FamilyContext, @Param('id') id: string) {
    await this.people.delete(ctx, id);
  }
}
