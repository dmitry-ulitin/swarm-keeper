import { type DynamicModule, Module } from '@nestjs/common';
import { databaseUrl } from '../../database/index.js';
import { JOBS_OPTIONS, type JobsOptions } from './jobs-options.js';
import { JOBS_DATABASE_URL, JobsService } from './jobs.service.js';

/** The job queue; `worker: true` only in the worker process. */
@Module({})
export class JobsModule {
  static forRoot(options: JobsOptions): DynamicModule {
    return {
      module: JobsModule,
      global: true,
      providers: [
        { provide: JOBS_OPTIONS, useValue: options },
        { provide: JOBS_DATABASE_URL, useFactory: () => databaseUrl() },
        JobsService,
      ],
      exports: [JobsService],
    };
  }
}
