/** A name as it is compared, in any case. */
export const lower = (name: string) => name.trim().normalize('NFC').toLowerCase();
/** Many type е for ё. */
export const loose = (name: string) => lower(name).replaceAll('ё', 'е');

/** Those whose name has the text, in the order given; those whose name begins with it first. */
export function matchPeople<T extends { name: string }>(people: readonly T[], text: string): T[] {
  const sought = loose(text);
  const found = people.filter((one) => loose(one.name).includes(sought));
  const begins = (one: T) => loose(one.name).startsWith(sought);
  return [...found.filter(begins), ...found.filter((one) => !begins(one))];
}
