import { PART_MAX_BYTES, PART_MAX_ITEMS } from './export-limits.js';
import { EntryNames, cleanName } from './zip-entries.js';

/** A file to pack, as the plan needs it; in timeline order, oldest first. */
export interface PlanFile {
  id: string;
  originalName: string;
  kind: string;
  sortAt: string | null;
  createdAt: Date;
  bytes: number;
}

export interface PlannedPart {
  assetIds: string[];
  /** The name of each file inside the ZIP, in the order of `assetIds`. */
  entryNames: string[];
  bytes: number;
}

/** The metadata file beside `entry`. */
export function sidecarName(entry: string): string {
  return `${entry}.json`;
}

/** Photos and videos by year, documents apart. */
function folderOf(file: PlanFile): string {
  if (file.kind === 'document') return 'Documents';
  return /^\d{4}/.exec(file.sortAt ?? '')?.[0] ?? String(file.createdAt.getUTCFullYear());
}

/**
 * Splits an archive export into parts and names every file in it. Names are unique across all the
 * parts, sidecars included, so they can be unpacked into one folder.
 */
export function planParts(files: PlanFile[]): PlannedPart[] {
  const names = new EntryNames();
  const parts: PlannedPart[] = [];
  let part: PlannedPart | undefined;
  for (const file of files) {
    if (
      !part ||
      part.assetIds.length >= PART_MAX_ITEMS ||
      part.bytes + file.bytes > PART_MAX_BYTES
    ) {
      part = { assetIds: [], entryNames: [], bytes: 0 };
      parts.push(part);
    }
    part.assetIds.push(file.id);
    part.entryNames.push(
      names.take(`${folderOf(file)}/${cleanName(file.originalName)}`, sidecarName),
    );
    part.bytes += file.bytes;
  }
  return parts;
}
