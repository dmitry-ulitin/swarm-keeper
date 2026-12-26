export type { PersonCard, PersonSummary } from './people.service.js';
export { PeopleModule } from './people.module.js';
export {
  type NamedPerson,
  type PersonChoice,
  nameToPerson,
  parsePersonChoice,
  unmakePerson,
} from './name-person.js';
export { PEOPLE_SCHEMAS } from './openapi.js';
