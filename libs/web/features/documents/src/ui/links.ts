/** The most tags, and the most people, one document carries (as the API). */
export const MAX_LINKS = 20;
/** The longest tag name, after trimming (as the API). */
export const MAX_TAG = 100;

/** A person named on a document. */
export interface PersonRef {
  id: string;
  name: string;
}

/**
 * `tags` with `raw` added: trimmed, at most MAX_TAG characters, never a second spelling of a tag
 * already there (any case; the first stays, as on the server), at most MAX_LINKS. The same list
 * when nothing is added.
 */
export function addTag(tags: string[], raw: string): string[] {
  const name = raw.trim();
  if (!name || name.length > MAX_TAG || tags.length >= MAX_LINKS) return tags;
  const lower = name.toLowerCase();
  return tags.some((tag) => tag.toLowerCase() === lower) ? tags : [...tags, name];
}

/** `people` with `person` added once, at most MAX_LINKS. The same list when nothing is added. */
export function addPerson(people: PersonRef[], person: PersonRef): PersonRef[] {
  if (people.length >= MAX_LINKS || people.some((p) => p.id === person.id)) return people;
  return [...people, person];
}
