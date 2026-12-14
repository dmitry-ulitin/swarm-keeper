import { PutBucketCorsCommand } from '@aws-sdk/client-s3';
import { s3Client } from './s3-blob-storage.js';
import type { StorageEnv } from './storage-env.js';

/** The web dev server (4200) and the e2e web server (4300), under both loopback names. */
export const DEV_ORIGINS = [
  'http://127.0.0.1:4200',
  'http://localhost:4200',
  'http://127.0.0.1:4300',
  'http://localhost:4300',
];

/**
 * Browsers upload straight to presigned URLs on another origin, so the bucket needs CORS.
 * The client reads ETag from part uploads to complete a multipart upload.
 */
export async function applyDevCors(env: StorageEnv, origins: string[]): Promise<void> {
  const client = s3Client(env);
  try {
    await client.send(
      new PutBucketCorsCommand({
        Bucket: env.bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: origins,
              AllowedMethods: ['PUT', 'GET', 'HEAD'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    );
  } finally {
    client.destroy();
  }
}
