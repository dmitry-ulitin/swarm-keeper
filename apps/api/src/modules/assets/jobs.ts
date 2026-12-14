/** pg-boss queues of the assets module. */
export const VERIFY_UPLOAD = 'asset.verify-upload';
export const CLEANUP_UPLOADS = 'upload.cleanup';

export interface VerifyUploadJob {
  familyId: string;
  userId: string;
  uploadId: string;
}
