import { HttpErrorResponse } from '@angular/common/http';
import { ZipEntryError } from './zip-reader';

/** Why a file failed, as the person reads it: plain words, never a code. */
export type UploadErrorKey =
  'network' | 'unsupported' | 'tooLarge' | 'damaged' | 'unpack' | 'unknown';

/** Verification found the bytes were not what the client said. */
const DAMAGED = new Set(['HASH_MISMATCH', 'UPLOAD_INCOMPLETE']);

/** What a failed request means for the person. */
export function errorKey(error: unknown): UploadErrorKey {
  if (error instanceof ZipEntryError) return 'unpack';
  if (!(error instanceof HttpErrorResponse)) return 'unknown';
  if (error.status === 0) return 'network';
  if (error.status === 415) return 'unsupported';
  if (error.status === 413) return 'tooLarge';
  return failureKey((error.error as { code?: string } | null)?.code);
}

/** What an upload that ended `failed` means, from its `errorCode`. */
export function failureKey(code: string | undefined): UploadErrorKey {
  return code && DAMAGED.has(code) ? 'damaged' : 'unknown';
}
