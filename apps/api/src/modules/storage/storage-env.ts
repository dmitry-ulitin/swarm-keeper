export interface StorageEnv {
  /** S3 API endpoint the API and worker use (S3_ENDPOINT). */
  endpoint: string;
  /** Endpoint presigned URLs point at, as clients reach it (S3_PUBLIC_ENDPOINT, default endpoint). */
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Largest file a client may upload (UPLOAD_MAX_BYTES, default 20 GiB). */
  uploadMaxBytes: number;
}

const DEFAULT_UPLOAD_MAX_BYTES = 20 * 1024 ** 3;

/**
 * S3 settings from the environment. Fails closed like `mailEnv`: the Garage defaults from
 * infra/dev/env.sh apply only when NODE_ENV is explicitly `development` or `test`.
 */
export function storageEnv(env: NodeJS.ProcessEnv = process.env): StorageEnv {
  const dev = env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test';
  const setting = (name: string, devDefault: string): string => {
    const value = env[name]?.trim();
    if (value) {
      return value;
    }
    if (!dev) {
      throw new Error(`${name} is required unless NODE_ENV is development or test`);
    }
    return devDefault;
  };
  const endpoint = setting('S3_ENDPOINT', 'http://127.0.0.1:3900');
  const region = setting('S3_REGION', 'garage');
  const accessKeyId = setting('S3_ACCESS_KEY_ID', 'GKec20a5351a7e7b4b01dffdad');
  const secretAccessKey = setting(
    'S3_SECRET_ACCESS_KEY',
    '2bbb10b202e463b4f75fa68c5fac50a71ca86e057c749d56630f5a391faf27b0',
  );
  const bucket = setting('S3_BUCKET', 'swarm-keeper');
  return {
    endpoint,
    publicEndpoint: env['S3_PUBLIC_ENDPOINT']?.trim() || endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    uploadMaxBytes: maxBytes(env['UPLOAD_MAX_BYTES']),
  };
}

function maxBytes(raw: string | undefined): number {
  if (!raw?.trim()) {
    return DEFAULT_UPLOAD_MAX_BYTES;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`UPLOAD_MAX_BYTES must be a positive integer, got ${raw}`);
  }
  return value;
}
