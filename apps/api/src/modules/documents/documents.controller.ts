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
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { FamilyContext } from '../../database/index.js';
import { ApiErrors, ref } from '../assets/index.js';
import { parseTagRename } from '../tags/index.js';
import { Family, RequirePermission } from '../identity/index.js';
import { parseDocumentPatch, parseDocumentQuery } from './document-input.js';
import { DocumentPagesService } from './document-pages.service.js';
import { parseAt, parsePageIds, parsePageOrder } from './pages-input.js';
import { DocumentsService } from './documents.service.js';

/** Documents: files their owners marked as documents, with a title, date, tags and people. */
@ApiTags('documents')
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly pages: DocumentPagesService,
  ) {}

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
  @ApiQuery({
    name: 'joinable',
    required: false,
    schema: { type: 'string', enum: ['true', 'false'] },
    description: 'Only the caller’s own pictures that can become pages of a document',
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

  @Post('join')
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'joinDocuments',
    summary: 'Make one document of the caller’s own pictures, ordered by when they were taken',
  })
  @ApiBody({ schema: ref('JoinInput') })
  @ApiCreatedResponse({ schema: ref('Document') })
  @ApiErrors(400, 403, 404, 409)
  join(@Family() ctx: FamilyContext, @Body() body: unknown) {
    return this.pages.join(ctx, parsePageIds(body, 2));
  }

  @Post(':id/pages')
  @HttpCode(200)
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'addDocumentPages',
    summary:
      'Add the caller’s own pictures to their document; one of a single picture becomes the ' +
      'first page of a new document, whose id is in the answer',
  })
  @ApiBody({ schema: ref('AddPagesInput') })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(400, 403, 404, 409)
  addPages(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.pages.add(ctx, id, parsePageIds(body, 1), parseAt(body));
  }

  @Put(':id/pages')
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'orderDocumentPages',
    summary: 'Put the pages of the caller’s own document in another order: exactly its pages',
  })
  @ApiBody({ schema: ref('PageOrderInput') })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(400, 403, 404, 409)
  orderPages(@Family() ctx: FamilyContext, @Param('id') id: string, @Body() body: unknown) {
    return this.pages.order(ctx, id, parsePageOrder(body));
  }

  @Delete(':id/pages/:pageId')
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'takeOutDocumentPage',
    summary:
      'Return a page to where it was before; when one is left, that picture becomes the ' +
      'document, and its id is in the answer',
  })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(403, 404, 409)
  takeOutPage(
    @Family() ctx: FamilyContext,
    @Param('id') id: string,
    @Param('pageId') pageId: string,
  ) {
    return this.pages.takeOut(ctx, id, pageId);
  }

  @Post(':id/split')
  @HttpCode(200)
  @RequirePermission('asset', 'update')
  @ApiOperation({
    operationId: 'splitDocument',
    summary: 'Take the caller’s own document apart: every page is what it was before',
  })
  @ApiOkResponse({ schema: ref('SplitResult') })
  @ApiErrors(403, 404, 409)
  split(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.pages.split(ctx, id);
  }

  @Post(':id/pdf')
  @HttpCode(200)
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'retryDocumentPdf',
    summary: 'Ask again for the PDF of a document made of pages, when it could not be made',
  })
  @ApiOkResponse({ schema: ref('Document') })
  @ApiErrors(403, 404)
  retryPdf(@Family() ctx: FamilyContext, @Param('id') id: string) {
    return this.pages.retryPdf(ctx, id);
  }

  @Get(':id')
  @RequirePermission('asset', 'read')
  @ApiOperation({
    operationId: 'getDocument',
    summary: 'One document as the caller sees it; a page’s id finds its document',
  })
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
