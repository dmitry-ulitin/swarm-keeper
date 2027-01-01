import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { DatabaseModule } from './database/index.js';
import { ErrorFilter } from './error.filter.js';
import { HealthController } from './health/health.controller.js';
import { AlbumsModule } from './modules/albums/index.js';
import { AssetsModule } from './modules/assets/index.js';
import { AuditModule } from './modules/audit/index.js';
import { DocumentsModule } from './modules/documents/index.js';
import { ExportsModule } from './modules/exports/index.js';
import { FacesModule } from './modules/faces/index.js';
import { IdentityModule } from './modules/identity/index.js';
import { JobsModule } from './modules/jobs/index.js';
import { LinksModule } from './modules/links/index.js';
import { PeopleModule } from './modules/people/index.js';
import { PlacesModule } from './modules/places/index.js';
import { SearchModule } from './modules/search/index.js';
import { TagsModule } from './modules/tags/index.js';

@Module({
  imports: [
    DatabaseModule,
    IdentityModule,
    AssetsModule,
    AlbumsModule,
    DocumentsModule,
    TagsModule,
    PeopleModule,
    ExportsModule,
    LinksModule,
    FacesModule,
    PlacesModule,
    SearchModule,
    AuditModule,
    JobsModule.forRoot({ worker: false }),
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule {}
