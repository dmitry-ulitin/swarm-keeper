/** Names and times of the files inside a ZIP download, and of the ZIP itself. */

// Control characters (C0, DEL, C1) never belong in a file name.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * `name` without control characters, without leading dots and separators (no hidden files, no
 * `../`), its other separators as `_`; may be empty. `_DSC0001.ARW` keeps its underscore.
 */
function clean(name: string): string {
  return name
    .replace(CONTROL, '')
    .trim()
    .replace(/^[./\\\s]+/, '')
    .replace(/[/\\]/g, '_')
    .trim();
}

/** A safe file name for a ZIP entry: no folders, nothing hidden; `file` when nothing is left. */
export function cleanName(name: string): string {
  return clean(name) || 'file';
}

/** The ZIP's own name: the album's title, or the day a selection was asked for (UTC). */
export function exportFileName(o: {
  kind: 'selection' | 'album';
  title: string | null;
  createdAt: Date;
}): string {
  if (o.kind === 'album') return `${clean(o.title ?? '') || 'album'}.zip`;
  return `photos-${o.createdAt.toISOString().slice(0, 10)}.zip`;
}
