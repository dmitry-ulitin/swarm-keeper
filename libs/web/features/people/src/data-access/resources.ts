import { httpResource } from '@angular/common/http';
import type {
  FaceGroupPage,
  FamilyMember,
  PersonCard,
  TimelinePage,
} from '@swarm-keeper/api-client';

/** One person's card; nothing is asked without an id. Call in an injection context. */
export function cardResource(id: () => string | undefined) {
  return httpResource<PersonCard>(() => (id() ? `/api/v1/people/${id()}` : undefined));
}

/** The family's members, to choose whose card it is. Call in an injection context. */
export function membersResource() {
  return httpResource<FamilyMember[]>(() => '/api/v1/family/members');
}

/** How many groups of new faces there are, whatever page of them. Call in an injection context. */
export function newFacesResource() {
  return httpResource<FaceGroupPage>(() => '/api/v1/faces/groups?limit=1');
}

/**
 * The latest photos somebody is named on; nothing is asked without an id. Call in an injection
 * context.
 */
export function latestPhotosResource(personId: () => string | undefined, limit: number) {
  return httpResource<TimelinePage>(() => {
    const person = personId();
    return person ? { url: '/api/v1/timeline', params: { person, limit } } : undefined;
  });
}
