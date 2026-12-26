import { httpResource } from '@angular/common/http';
import type { FamilyMember, PersonCard } from '@swarm-keeper/api-client';

/** One person's card. Call in an injection context. */
export function cardResource(id: () => string) {
  return httpResource<PersonCard>(() => `/api/v1/people/${id()}`);
}

/** The family's members, to choose whose card it is. Call in an injection context. */
export function membersResource() {
  return httpResource<{ members: FamilyMember[] }>(() => '/api/v1/family/members');
}
