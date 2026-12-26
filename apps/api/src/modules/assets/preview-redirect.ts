import type { BlobStorage } from '../storage/index.js';

/** Presigned URLs live an hour; the redirect to one is cached for less, so it never goes stale. */
export const URL_SECONDS = 60 * 60;
const REDIRECT_CACHE = 'private, max-age=3000';
/** Derivative bytes never change under their key: the browser may keep them for good. */
export const IMMUTABLE = 'private, max-age=31536000, immutable';

/** The part of the Express response the controllers use. */
export interface HeaderResponse {
  setHeader(name: string, value: string): unknown;
}

/** A presigned URL of a stored WebP: a preview, a thumbnail or the picture of a face. */
export const presignPicture = (storage: BlobStorage, key: string): Promise<string> =>
  storage.presignGet(key, {
    expiresIn: URL_SECONDS,
    contentType: 'image/webp',
    cacheControl: IMMUTABLE,
  });

/** Only a redirect is cacheable: an error (a preview not ready yet) must be asked again. */
export function redirect(
  res: HeaderResponse,
  url: string,
  cache = REDIRECT_CACHE,
): { url: string; statusCode: number } {
  res.setHeader('Cache-Control', cache);
  return { url, statusCode: 302 };
}
