import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { parseTagRename } from '../tags/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseDocumentPatch, parseDocumentQuery } from './document-input.js';
import { DocumentsService } from './documents.service.js';

/** Documents: files their owners marked as documents, with a title, date, tags and people. */
@ApiTags('documents')
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'listDocuments',
    summary: 'The documents the caller sees, newest first',
  })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 200 },
  })
  @ApiQuery({ name: 'tag', required: false, schema: { type: 'string' }, description: 'Any case' })
  @ApiQuery({ name: 'person', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'q',
    required: false,
    schema: { type: 'string', maxLength: 100 },
    description: 'Part of a title, tag or person name, any case',
  })
  @ApiOkResponse({ schema: ref('DocumentPage') })
  @ApiErrors(400)
  list(@Family() ctx: FamilyContext, @Query() query: Record<string, unknown>) {
    return this.documents.list(ctx, parseDocumentQuery(query));
  }

  @Get('tags')
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'listDocumentTags',
    summary: 'The tags on documents the caller sees, most used first',
  })
  @ApiOkResponse({ schema: ref('DocumentTagList') })
  tags(@Family() ctx: FamilyContext) {
    return this.documents.tags(ctx);
  }

  @Post('tags/rename')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'renameDocumentTag',
    deprecated: true,
    summary: 'Rename a tag on documents alone; POST /tags/rename changes photos too',
  })
  @ApiBody({ schema: ref('TagRename') })
  @ApiOkResponse({ schema: ref('TagRenameResult') })
  @ApiErrors(400, 403, 404)
  renameTag(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.documents.renameTag(ctx, parseTagRename(body));
  }

  @Get(':id')
  @RequirePermission('asset', 'read')
  @ApiOperation({ operationId: 'getDocument', summary: 'One document as the caller sees it' })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(404)
  get(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.documents.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'updateDocument',
    summary: 'Change a document’s title, date, tags or people',
  })
  @ApiBody({ schema: ref('DocumentPatch') })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(400, 403, 404)
  update(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.documents.update(ctx, id, parseDocumentPatch(body));
  }
}
