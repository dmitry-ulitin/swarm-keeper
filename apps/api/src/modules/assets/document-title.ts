/** The longest document title. */
export const MAX_TITLE = 300;

/**
 * A new document's title: its file name without the last extension, trimmed and cut to
 * `MAX_TITLE`. A name that is only an extension (".pdf") stays whole.
 */
export function titleFromName(name: string): string {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf('.');
  const base = dot > 0 ? trimmed.slice(0, dot).trim() : trimmed;
  return (base || trimmed).slice(0, MAX_TITLE);
}
