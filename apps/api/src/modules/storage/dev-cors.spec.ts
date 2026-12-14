import { describe, expect, it } from 'vitest';
import { DEV_ORIGINS, applyDevCors } from './dev-cors.js';
import { storageEnv } from './storage-env.js';

describe('applyDevCors', () => {
  it('lets the dev web origins PUT to the bucket and read the ETag', async () => {
    const env = storageEnv();
    await applyDevCors(env, DEV_ORIGINS);
    const res = await fetch(`${env.endpoint}/${env.bucket}/any-key`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:4200',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:4200');
    expect(res.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('etag');
  });

  it('includes both dev and e2e web origins', () => {
    expect(DEV_ORIGINS).toEqual([
      'http://127.0.0.1:4200',
      'http://localhost:4200',
      'http://127.0.0.1:4300',
      'http://localhost:4300',
    ]);
  });
});
