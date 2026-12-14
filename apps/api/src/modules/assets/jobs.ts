/** pg-boss queues of the assets module. */
export const VERIFY_UPLOAD = 'asset.verify-upload';
export const CLEANUP_UPLOADS = 'upload.cleanup';
export const PROCESS_BLOB = 'asset.process-blob';

/** A large HEIC decode takes seconds; a stuck attempt expires and is retried. */
export const PROCESS_RETRY = { retryLimit: 5, retryBackoff: true, expireInSeconds: 30 * 60 };

export interface VerifyUploadJob {
  familyId: string;
  userId: string;
  uploadId: string;
}

/** Processing works per blob: no person acts, so it runs as the system actor. */
export interface ProcessBlobJob {
  familyId: string;
  blobId: string;
}
