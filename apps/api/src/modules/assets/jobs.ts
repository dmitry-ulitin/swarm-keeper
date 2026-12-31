import type { PictureEdits } from './picture-edits.js';

/** pg-boss queues of the assets module. */
export const VERIFY_UPLOAD = 'asset.verify-upload';
export const CLEANUP_UPLOADS = 'upload.cleanup';
export const PROCESS_BLOB = 'asset.process-blob';
export const TRANSCODE_VIDEO = 'asset.transcode-video';
export const PURGE_TRASH = 'trash.purge';
export const TEXT_SAFETY_NET = 'text.safety-net';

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

/** A long film takes a while at `veryfast`: an attempt may run for hours before it expires. */
export const TRANSCODE_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 6 * 60 * 60 };

/** The 720p rendition of a ready video blob, and its poster if it has none (videos from A2). */
export interface TranscodeVideoJob {
  familyId: string;
  blobId: string;
}

export const RENDER_EDITS = 'asset.render-edits';
export const RENDER_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 30 * 60 };

/** The corrected copy of an asset's picture (A8c), stored as the blob `blobId`. */
export interface RenderEditsJob {
  familyId: string;
  assetId: string;
  blobId: string;
  edits: PictureEdits;
}

export const BUILD_PDF = 'document.build-pdf';

/** The PDF of a document made of pages (A8d), for one version of them, as the blob `blobId`. */
export interface BuildPdfJob {
  familyId: string;
  assetId: string;
  version: number;
  blobId: string;
}

export const EXTRACT_TEXT = 'asset.extract-text';
/** A 100-page scan is read page by page for many minutes: an attempt may run for an hour or two. */
export const EXTRACT_RETRY = { retryLimit: 3, retryBackoff: true, expireInSeconds: 2 * 60 * 60 };
/** Pages read per blob, at most. */
export const TEXT_PAGE_LIMIT = 100;

/** The text of a ready blob that a document uses, page by page (A8b). */
export interface ExtractTextJob {
  familyId: string;
  blobId: string;
}

export const FIND_FACES = 'face.find';
export const CROP_FACE = 'face.crop';
export const GROUP_FACES = 'face.group';
export const FACES_SAFETY_NET = 'face.safety-net';
/** A photo takes a second or two, and the models some seconds to load. */
export const FACES_RETRY = { ...EXTRACT_RETRY, expireInSeconds: 10 * 60 };

/**
 * Of photos somebody just uploaded or brought back: they are looked at one at a time, and a first
 * pass over an archive, which takes hours, lets these go before the rest.
 */
export const FACES_SOON = { ...FACES_RETRY, priority: 1 };

/** The faces of a ready blob that a photo uses (A15); handled by the faces module. */
export interface FindFacesJob {
  familyId: string;
  blobId: string;
}

/** The picture of a face drawn by hand. */
export interface CropFaceJob {
  familyId: string;
  faceId: string;
}

export const NAME_PLACES = 'place.name';
export const PLACES_SAFETY_NET = 'place.safety-net';

/** Photos of a family have places without names (A11h); handled by the places module. */
export interface NamePlacesJob {
  familyId: string;
}

/** Faces wait to be put into groups (`face.placed_at` is null), or averages are stale. */
export interface GroupFacesJob {
  familyId: string;
}
