/** Limits and queues of ZIP downloads (A10a). */

/** Files one export may hold. */
export const EXPORT_MAX_ITEMS = 5000;
/** Bytes of originals one export may hold. */
export const EXPORT_MAX_BYTES = 50 * 2 ** 30;
/** Exports a person may have waiting or being built at once. */
export const EXPORT_MAX_ACTIVE = 3;
/** Days a ready ZIP is kept, and a failed or cancelled row lingers. */
export const EXPORT_KEEP_DAYS = 7;

/** Small exports: a few photos for a print shop never wait behind a whole archive. */
export const EXPORT_BUILD = 'export.build';
export const EXPORT_BUILD_LARGE = 'export.build-large';
export const EXPORT_CLEANUP = 'export.cleanup';

const SMALL_ITEMS = 200;
const SMALL_BYTES = 2 * 2 ** 30;

/** A 5,000-photo JPEG export takes hours: an attempt may run long before it expires. */
export const EXPORT_RETRY = { retryLimit: 2, retryBackoff: true, expireInSeconds: 6 * 60 * 60 };

/** The queue an export of `items` files and `bytes` of originals goes to. */
export function laneFor(items: number, bytes: number): string {
  return items <= SMALL_ITEMS && bytes <= SMALL_BYTES ? EXPORT_BUILD : EXPORT_BUILD_LARGE;
}

/** Where an export's ZIP is stored. */
export function exportKey(familyId: string, id: string): string {
  return `exports/${familyId}/${id}.zip`;
}

/** The job that builds one export, as its requester. */
export interface BuildExportJob {
  familyId: string;
  userId: string;
  exportId: string;
}
