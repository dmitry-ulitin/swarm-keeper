// pnpm s3:cors — lets the web dev and e2e servers upload straight to the dev bucket (browser
// PUTs to presigned URLs are cross-origin). Development only: production CORS belongs to the
// deployment. Idempotent; `pnpm infra:up` runs it.
import { Logger } from '@nestjs/common';
import { DEV_ORIGINS, applyDevCors, storageEnv } from './modules/storage/index.js';

const nodeEnv = process.env['NODE_ENV'] ?? 'development';
if (nodeEnv !== 'development' && nodeEnv !== 'test') {
  throw new Error('pnpm s3:cors only configures the dev bucket (NODE_ENV development or test)');
}
const env = storageEnv({ ...process.env, NODE_ENV: nodeEnv });
await applyDevCors(env, DEV_ORIGINS);
new Logger('S3Cors').log(`Bucket ${env.bucket} accepts uploads from ${DEV_ORIGINS.join(', ')}`);
