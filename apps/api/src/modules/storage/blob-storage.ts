import type { Readable } from 'node:stream';

export const BLOB_STORAGE = Symbol('BLOB_STORAGE');
export const STORAGE_ENV = Symbol('STORAGE_ENV');

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

/**
 * File bytes live only behind this interface (S3-compatible storage). Clients upload straight to
 * presigned URLs; the API and worker only register, check, read and delete objects.
 */
export interface BlobStorage {
  presignPut(
    key: string,
    o: { contentLength: number; contentType: string; expiresIn: number },
  ): Promise<string>;
  /** Starts a multipart upload and returns its upload id. */
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn: number,
  ): Promise<string>;
  completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** The object's size, or null when there is no such object. */
  head(key: string): Promise<{ size: number } | null>;
  read(key: string): Promise<Readable>;
  /** Deletes the object; no error when it does not exist. */
  delete(key: string): Promise<void>;
}
