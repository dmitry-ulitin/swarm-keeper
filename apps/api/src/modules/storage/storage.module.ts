import { Module } from '@nestjs/common';
import { BLOB_STORAGE, STORAGE_ENV } from './blob-storage.js';
import { S3BlobStorage } from './s3-blob-storage.js';
import { type StorageEnv, storageEnv } from './storage-env.js';

@Module({
  providers: [
    { provide: STORAGE_ENV, useFactory: () => storageEnv() },
    {
      provide: BLOB_STORAGE,
      inject: [STORAGE_ENV],
      useFactory: (env: StorageEnv) => new S3BlobStorage(env),
    },
  ],
  exports: [BLOB_STORAGE, STORAGE_ENV],
})
export class StorageModule {}
