import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { NewPersonInput, PersonCard, PersonInput, PersonList } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

const URL = '/api/v1/people';
const search = (q: string): { params: Record<string, string> } => ({ params: q ? { q } : {} });

/** The family's people and their cards (`/api/v1/people`), for every feature that names people. */
@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);

  list(q = ''): Promise<PersonList> {
    return firstValueFrom(this.http.get<PersonList>(URL, search(q)));
  }

  card(id: string): Promise<PersonCard> {
    return firstValueFrom(this.http.get<PersonCard>(`${URL}/${id}`));
  }

  create(input: NewPersonInput): Promise<PersonCard> {
    return firstValueFrom(this.http.post<PersonCard>(URL, input));
  }

  update(id: string, input: PersonInput): Promise<PersonCard> {
    return firstValueFrom(this.http.patch<PersonCard>(`${URL}/${id}`, input));
  }

  remove(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${URL}/${id}`));
  }

  /** Says whose card it is; if another member has it, the two exchange cards. */
  setAccount(id: string, userId: string): Promise<PersonCard> {
    return firstValueFrom(this.http.put<PersonCard>(`${URL}/${id}/account`, { userId }));
  }
}

/** The family's people by name, those `q` finds. Call in an injection context. */
export function peopleResource(q: () => string = () => '') {
  return httpResource<PersonList>(() => ({ url: URL, ...search(q()) }), {
    defaultValue: { people: [] },
  });
}
