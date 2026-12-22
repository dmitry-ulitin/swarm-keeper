/** Names and times of the files inside a ZIP download, and of the ZIP itself. */

// Control characters (C0, DEL, C1) never belong in a file name.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * `name` without control characters, without leading dots and separators (no hidden files, no
 * `../`), its other separators as `_`; may be empty. In one Unicode form (NFC): a Mac may send
 * `й` as two characters, and takes both forms for one name when unpacking. `_DSC0001.ARW` keeps its underscore.
 */
function clean(name: string): string {
  return name
    .normalize('NFC')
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

/** Unique entry names within one ZIP: a name taken again, in any case, gets ` (2)`, ` (3)`… */
export class EntryNames {
  private readonly taken = new Set<string>();
  /** The number to try next for a name, so thousands of equal names stay cheap. */
  private readonly next = new Map<string, number>();

  /** `companion` names a second entry that goes with the first and must be free as well. */
  take(name: string, companion?: (name: string) => string): string {
    const dot = name.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const wanted = (candidate: string) =>
      [candidate, ...(companion ? [companion(candidate)] : [])].map((n) => n.toLowerCase());
    let candidate = name;
    let n = this.next.get(name.toLowerCase()) ?? 2;
    while (wanted(candidate).some((entry) => this.taken.has(entry))) {
      candidate = `${base} (${n++})${ext}`;
    }
    this.next.set(name.toLowerCase(), n);
    for (const entry of wanted(candidate)) this.taken.add(entry);
    return candidate;
  }
}

/** A converted file's name: its extension becomes `.jpg`. */
export function jpegName(name: string): string {
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name}.jpg`;
}

/**
 * An entry's modification time: `sort_at` (the capture time, else the file's, else the upload's)
 * read as local wall time, so unpacked files sort as the timeline does; without it, the upload.
 * Times before 1980 stay in the extended timestamp (the ZIP writer clamps only the DOS field),
 * but that field holds unsigned seconds since 1970: earlier or past-2106 times are held at its
 * ends, or the writer throws outside any handler and takes the worker down.
 */
export function entryTime(sortAt: string | null, createdAt: Date): Date {
  if (!sortAt) return createdAt;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(sortAt);
  if (!m) return createdAt;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(y, mo - 1, d, h, mi, s);
  date.setFullYear(y); // years 0–99 would otherwise mean 1900–1999
  return new Date(Math.min(Math.max(date.getTime(), 0), UT_MAX_MS));
}

/** The last time the ZIP extended timestamp holds: 2^32 − 1 seconds after 1970. */
const UT_MAX_MS = 0xffffffff * 1000;
