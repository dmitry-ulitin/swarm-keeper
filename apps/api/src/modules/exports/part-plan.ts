import { PART_MAX_BYTES, PART_MAX_ITEMS } from './export-limits.js';
import { EntryNames, cleanFolder, cleanName } from './zip-entries.js';

/** A file to pack, as the plan needs it; in timeline order, oldest first. */
export interface PlanFile {
  id: string;
  originalName: string;
  kind: string;
  sortAt: string | null;
  createdAt: Date;
  bytes: number;
  /** Of a page: the document made of pages (A8d) it is in, and its place there. */
  page?: { document: string; title: string; number: number; pages: number };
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

/** `01 front.jpg`: the pages of a document sort by name as they go in it. */
function pageName(name: string, { number, pages }: NonNullable<PlanFile['page']>): string {
  return cleanName(`${String(number).padStart(pages < 100 ? 2 : 3, '0')} ${name}`);
}

/** Photos and videos by year, documents apart. */
function folderOf(file: PlanFile): string {
  if (file.kind === 'document') return 'Documents';
  return /^\d{4}/.exec(file.sortAt ?? '')?.[0] ?? String(file.createdAt.getUTCFullYear());
}

/**
 * Splits an archive export into parts and names every file in it. Names are unique across all the
 * parts, sidecars included, so they can be unpacked into one folder. The pages of a document have a
 * folder of their own.
 */
export function planParts(files: PlanFile[]): PlannedPart[] {
  const names = new EntryNames();
  const folders = new Map<string, string>();
  const pathOf = (file: PlanFile): string => {
    if (!file.page) return `${folderOf(file)}/${cleanName(file.originalName)}`;
    const { document, title } = file.page;
    const folder = folders.get(document) ?? names.takeFolder(`Documents/${cleanFolder(title)}`);
    folders.set(document, folder);
    return `${folder}/${pageName(file.originalName, file.page)}`;
  };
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
    part.entryNames.push(names.take(pathOf(file), sidecarName));
    part.bytes += file.bytes;
  }
  return parts;
}
