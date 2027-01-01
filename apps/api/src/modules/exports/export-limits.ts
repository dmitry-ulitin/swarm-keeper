/** Limits and queues of ZIP downloads (A10a). */

/** Files one export may hold. */
export const EXPORT_MAX_ITEMS = 5000;
/** Bytes of originals one export may hold. */
export const EXPORT_MAX_BYTES = 50 * 2 ** 30;
/** Exports a person may have waiting or being built at once. */
export const EXPORT_MAX_ACTIVE = 3;
/** Days a ready ZIP is kept, and a failed or cancelled row lingers. */
export const EXPORT_KEEP_DAYS = 7;

/** A presigned download stays valid long enough to start; S3 checks it only at the start. */
export const EXPORT_URL_SECONDS = 60 * 60;

/** Small exports: a few photos for a print shop never wait behind a whole archive. */
export const EXPORT_BUILD = 'export.build';
export const EXPORT_BUILD_LARGE = 'export.build-large';
export const EXPORT_CLEANUP = 'export.cleanup';

/** Tells the requester by email that every part of their archive export is ready (A10b). */
export const EXPORT_ANNOUNCE = 'export.announce';

/** A mail server down for a while must not cost the requester the news. */
export const EXPORT_ANNOUNCE_RETRY = { retryLimit: 8, retryDelay: 60, retryBackoff: true };

/** Originals one part of an archive export may hold; a larger single file is a part by itself. */
export const PART_MAX_BYTES = 10 * 2 ** 30;
export const PART_MAX_ITEMS = 5000;
/** Archive exports a person may have waiting or being built at once, per family. */
export const ARCHIVE_MAX_ACTIVE = 1;

const SMALL_ITEMS = 200;
const SMALL_BYTES = 2 * 2 ** 30;

/** A 5,000-photo JPEG export takes hours: an attempt may run long before it expires. */
export const EXPORT_RETRY = { retryLimit: 2, retryBackoff: true, expireInSeconds: 6 * 60 * 60 };

/** One part of an archive: a short outage of the storage must not cost the parts already built. */
export const PART_RETRY = { ...EXPORT_RETRY, retryLimit: 5, retryDelay: 60 };

/** A ZIP of `items` files and `bytes` of originals is built apart from the small ones. */
export function isLarge(items: number, bytes: number): boolean {
  return items > SMALL_ITEMS || bytes > SMALL_BYTES;
}

/** The queue an export of `items` files and `bytes` of originals goes to. */
export function laneFor(items: number, bytes: number): string {
  return isLarge(items, bytes) ? EXPORT_BUILD_LARGE : EXPORT_BUILD;
}

/**
 * Where one attempt of an export stores its ZIP. Each attempt has a key of its own, and every
 * write of an attempt requires the row to still hold that key: an attempt that overran its expiry
 * while a retry took over can only ever touch (and delete) its own object.
 */
export function exportKey(familyId: string, id: string, attempt: string): string {
  return `exports/${familyId}/${id}-${attempt}.zip`;
}

/** Where one attempt of one part of an archive export stores its ZIP; see `exportKey`. */
export function partKey(
  familyId: string,
  exportId: string,
  number: number,
  attempt: string,
): string {
  return `exports/${familyId}/${exportId}-${number}-${attempt}.zip`;
}

/** Waiting or building rows untouched this long are given up by the nightly cleanup. */
export const EXPORT_STUCK_DAYS = 2;

/** The job that builds one export, as its requester. */
export interface BuildExportJob {
  familyId: string;
  userId: string;
  exportId: string;
}

/** The job that builds one part of an archive export; finishing it queues the next. */
export interface BuildPartJob extends BuildExportJob {
  part: number;
}
