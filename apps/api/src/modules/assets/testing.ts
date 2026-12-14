// Test helpers for the archive routes: an app with storage, jobs and assets, and an upload client.
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Database } from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, startAuthApp } from '../identity/testing.js';
import { JobsModule } from '../jobs/index.js';
import { StorageModule } from '../storage/index.js';
import { AssetsModule } from './assets.module.js';

export async function startArchiveApp(
  options: { worker?: boolean } = {},
): Promise<{ app: INestApplication; db: Database; auth: Auth }> {
  return startAuthApp([], {
    imports: [StorageModule, JobsModule.forRoot({ worker: options.worker ?? false }), AssetsModule],
  });
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export interface InitAnswer {
  status: 'exists' | 'upload';
  assetId?: string;
  uploadId?: string;
  partSize?: number;
  parts?: { partNumber: number; url: string }[];
}

/** A client of the upload routes for one session. */
export function uploadClient(app: INestApplication, authorization: string) {
  const call = (method: 'get' | 'post', path: string) => {
    const server = request(app.getHttpServer());
    return (method === 'get' ? server.get(path) : server.post(path))
      .set('Authorization', authorization)
      .set('x-forwarded-for', clientIp());
  };
  return {
    init: (body: object) => call('post', '/uploads').send(body),
    parts: (id: string, partNumbers: number[]) =>
      call('post', `/uploads/${id}/parts`).send({ partNumbers }),
    complete: (id: string, parts?: { partNumber: number; etag: string }[]) =>
      call('post', `/uploads/${id}/complete`).send(parts ? { parts } : {}),
    status: (id: string) => call('get', `/uploads/${id}`),
  };
}

/**
 * PUTs each slice of `bytes` to its presigned part URL; returns the ETags for complete.
 * A single-part upload is a plain PUT signed with the file's content type.
 */
export async function putParts(
  bytes: Uint8Array,
  answer: InitAnswer,
  contentType: string,
): Promise<{ partNumber: number; etag: string }[]> {
  const out = [];
  const single = answer.parts?.length === 1;
  for (const part of answer.parts ?? []) {
    const start = (part.partNumber - 1) * (answer.partSize ?? 0);
    const res = await fetch(part.url, {
      method: 'PUT',
      body: bytes.subarray(start, start + (answer.partSize ?? 0)),
      headers: single ? { 'content-type': contentType } : {},
    });
    if (!res.ok) {
      throw new Error(`PUT part ${part.partNumber}: ${res.status} ${await res.text()}`);
    }
    out.push({ partNumber: part.partNumber, etag: res.headers.get('etag') ?? '' });
  }
  return out;
}
