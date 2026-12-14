import { describe, expect, it } from 'vitest';
import { storageEnv } from './storage-env.js';

describe('storageEnv', () => {
  it('uses the dev defaults from infra/dev/env.sh in development and test', () => {
    expect(storageEnv({ NODE_ENV: 'test' })).toEqual({
      endpoint: 'http://127.0.0.1:3900',
      publicEndpoint: 'http://127.0.0.1:3900',
      region: 'garage',
      bucket: 'swarm-keeper',
      accessKeyId: 'GKec20a5351a7e7b4b01dffdad',
      secretAccessKey: '2bbb10b202e463b4f75fa68c5fac50a71ca86e057c749d56630f5a391faf27b0',
      uploadMaxBytes: 21474836480,
    });
  });

  it('defaults the public endpoint to the endpoint', () => {
    expect(
      storageEnv({ NODE_ENV: 'development', S3_ENDPOINT: 'http://s3.internal:3900' })
        .publicEndpoint,
    ).toBe('http://s3.internal:3900');
    expect(
      storageEnv({
        NODE_ENV: 'development',
        S3_ENDPOINT: 'http://s3.internal:3900',
        S3_PUBLIC_ENDPOINT: 'https://s3.example',
      }).publicEndpoint,
    ).toBe('https://s3.example');
  });

  it('requires every S3 setting outside development and test', () => {
    expect(() => storageEnv({ NODE_ENV: 'production' })).toThrow(/S3_ENDPOINT/);
    expect(() =>
      storageEnv({
        NODE_ENV: 'production',
        S3_ENDPOINT: 'https://s3.example',
        S3_REGION: 'eu',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
      }),
    ).toThrow(/S3_BUCKET/);
  });

  it('parses UPLOAD_MAX_BYTES and rejects non-positive values', () => {
    expect(storageEnv({ NODE_ENV: 'test', UPLOAD_MAX_BYTES: '1048576' }).uploadMaxBytes).toBe(
      1048576,
    );
    expect(() => storageEnv({ NODE_ENV: 'test', UPLOAD_MAX_BYTES: '0' })).toThrow(
      /UPLOAD_MAX_BYTES/,
    );
    expect(() => storageEnv({ NODE_ENV: 'test', UPLOAD_MAX_BYTES: 'big' })).toThrow(
      /UPLOAD_MAX_BYTES/,
    );
  });
});
