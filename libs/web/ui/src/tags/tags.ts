/** The longest tag, after trimming (as the API). */
export const MAX_TAG = 100;
/** The most tags one photo or document carries (as the API). */
export const MAX_TAGS = 20;
/** More than one looks through: typing on finds the rest. */
const MAX_SHOWN = 8;

const lower = (tag: string) => tag.trim().toLowerCase();

/** Whether the two are one tag: the same name in any case. */
export const sameTag = (a: string, b: string): boolean => lower(a) === lower(b);

/**
 * `tags` with `raw` added: trimmed, at most MAX_TAG characters, never a second spelling of a tag
 * already there (the first stays, as on the server), at most MAX_TAGS. The same list when nothing
 * is added.
 */
export function addTag(tags: string[], raw: string): string[] {
  const name = raw.trim();
  if (!name || name.length > MAX_TAG || tags.length >= MAX_TAGS) return tags;
  return tags.some((tag) => sameTag(tag, name)) ? tags : [...tags, name];
}

/** Tags of `all` with the typed text in them and not chosen yet, in the order given. */
export function suggestTags(
  all: readonly string[],
  chosen: readonly string[],
  typed: string,
): string[] {
  const taken = new Set(chosen.map(lower));
  const text = lower(typed);
  return all
    .filter((tag) => !taken.has(lower(tag)) && lower(tag).includes(text))
    .slice(0, MAX_SHOWN);
}
