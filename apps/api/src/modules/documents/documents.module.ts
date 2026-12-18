import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { PeopleController } from './people.controller.js';
import { PeopleService } from './people.service.js';

/** Documents (assets of kind document) with their descriptions, tags and people. */
@Module({
  controllers: [DocumentsController, PeopleController],
  providers: [DocumentsService, PeopleService],
})
export class DocumentsModule {}
