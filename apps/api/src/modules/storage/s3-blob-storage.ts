import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { BlobStorage, CompletedPart } from './blob-storage.js';
import type { StorageEnv } from './storage-env.js';

export function s3Client(env: StorageEnv, endpoint = env.endpoint): S3Client {
  return new S3Client({
    endpoint,
    region: env.region,
    forcePathStyle: true,
    credentials: { accessKeyId: env.accessKeyId, secretAccessKey: env.secretAccessKey },
    // Garage does not support the default CRC32 request checksums on every call.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/** BlobStorage on any S3-compatible service (Garage in development). */
export class S3BlobStorage implements BlobStorage {
  private readonly client: S3Client;
  /** Presigned URLs carry the host the client will reach, which may differ from ours. */
  private readonly presigner: S3Client;
  private readonly bucket: string;

  constructor(env: StorageEnv) {
    this.client = s3Client(env);
    this.presigner = s3Client(env, env.publicEndpoint);
    this.bucket = env.bucket;
  }

  presignPut(
    key: string,
    o: { contentLength: number; contentType: string; expiresIn: number },
  ): Promise<string> {
    return getSignedUrl(
      this.presigner,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentLength: o.contentLength,
        ContentType: o.contentType,
      }),
      { expiresIn: o.expiresIn },
    );
  }

  async createMultipart(key: string, contentType: string): Promise<string> {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
    );
    if (!res.UploadId) {
      throw new Error('S3 returned no multipart upload id');
    }
    return res.UploadId;
  }

  presignPart(key: string, uploadId: string, partNumber: number, expiresIn: number) {
    return getSignedUrl(
      this.presigner,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn },
    );
  }

  async completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void> {
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    );
  }

  async abortMultipart(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
  }

  async putStream(key: string, body: Readable, contentType: string): Promise<{ size: number }> {
    let size = 0;
    const counted = new PassThrough();
    counted.on('data', (chunk: Buffer) => {
      size += chunk.length;
    });
    const upload = new Upload({
      client: this.client,
      // 8 MiB parts, two in flight: about 16 MiB of memory whatever the object's size.
      partSize: 8 * 1024 * 1024,
      queueSize: 2,
      params: { Bucket: this.bucket, Key: key, Body: counted, ContentType: contentType },
    });
    await Promise.all([pipeline(body, counted), upload.done()]);
    return { size };
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
      }),
    );
  }

  presignGet(
    key: string,
    o: {
      expiresIn: number;
      contentType?: string;
      cacheControl?: string;
      contentDisposition?: string;
    },
  ): Promise<string> {
    return getSignedUrl(
      this.presigner,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: o.contentType,
        ResponseCacheControl: o.cacheControl,
        ResponseContentDisposition: o.contentDisposition,
      }),
      { expiresIn: o.expiresIn },
    );
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0 };
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  }

  async read(key: string): Promise<Readable> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!(res.Body instanceof Readable)) {
      throw new Error('S3 returned no readable body');
    }
    return res.Body;
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** HEAD answers a bare 404 (NotFound); GET answers NoSuchKey. */
export function isMissing(error: unknown): boolean {
  return (
    error instanceof NotFound ||
    error instanceof NoSuchKey ||
    (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404
  );
}

/** No such object, by an answer of the storage; without its bucket it can say nothing of any. */
export function isGone(error: unknown): boolean {
  return isMissing(error) && (error as Error).name !== 'NoSuchBucket';
}
