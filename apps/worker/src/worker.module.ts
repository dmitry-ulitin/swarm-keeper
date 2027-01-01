import { Module } from '@nestjs/common';
import {
  AssetsModule,
  DatabaseModule,
  DocumentsModule,
  ExportsModule,
  FacesModule,
  JobsModule,
  LinksModule,
  PlacesModule,
} from '@swarm-keeper/api';

/** The API codebase in worker mode: job processing modules only, no HTTP. */
@Module({
  imports: [
    DatabaseModule,
    JobsModule.forRoot({ worker: true }),
    AssetsModule,
    DocumentsModule,
    ExportsModule,
    FacesModule,
    LinksModule,
    PlacesModule,
  ],
})
export class WorkerModule {}
