import { Module } from '@nestjs/common';
import { DocumentPagesService } from './document-pages.service.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';

/** Documents (assets of kind document) with their descriptions, tags and people. */
@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentPagesService],
})
export class DocumentsModule {}
