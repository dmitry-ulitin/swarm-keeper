/** The most people one document names (as the API). */
export const MAX_LINKS = 20;

/** A person named on a document. */
export interface PersonRef {
  id: string;
  name: string;
}

/** `people` with `person` added once, at most MAX_LINKS. The same list when nothing is added. */
export function addPerson(people: PersonRef[], person: PersonRef): PersonRef[] {
  if (people.length >= MAX_LINKS || people.some((p) => p.id === person.id)) return people;
  return [...people, person];
}
