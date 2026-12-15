import type { Readable } from 'node:stream';

export const BLOB_STORAGE = Symbol('BLOB_STORAGE');
export const STORAGE_ENV = Symbol('STORAGE_ENV');

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

/**
 * File bytes live only behind this interface (S3-compatible storage). Clients upload straight to
 * presigned URLs; the API and worker register, check, read and delete objects, and the worker
 * writes derivatives.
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
  /** Writes a whole object (derivatives; originals are uploaded by clients). */
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /**
   * Writes an object of any size from a stream (renditions made by the worker), in parts when
   * it is large, without holding it in memory. Returns the bytes written.
   */
  putStream(key: string, body: Readable, contentType: string): Promise<{ size: number }>;
  /** A presigned GET; the optional values override the response's headers. */
  presignGet(
    key: string,
    o: {
      expiresIn: number;
      contentType?: string;
      cacheControl?: string;
      contentDisposition?: string;
    },
  ): Promise<string>;
  /** The object's size, or null when there is no such object. */
  head(key: string): Promise<{ size: number } | null>;
  read(key: string): Promise<Readable>;
  /** Deletes the object; no error when it does not exist. */
  delete(key: string): Promise<void>;
}
