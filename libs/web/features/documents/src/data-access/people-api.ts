import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Person, PersonList } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The family's people (`/api/v1/people`). */
@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);

  list(): Promise<PersonList> {
    return firstValueFrom(this.http.get<PersonList>('/api/v1/people'));
  }

  create(name: string): Promise<Person> {
    return firstValueFrom(this.http.post<Person>('/api/v1/people', { name }));
  }

  rename(id: string, name: string): Promise<Person> {
    return firstValueFrom(this.http.patch<Person>(`/api/v1/people/${id}`, { name }));
  }

  remove(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`/api/v1/people/${id}`));
  }
}

/** The family's people, by name. Call in an injection context. */
export function peopleResource() {
  return httpResource<PersonList>(() => '/api/v1/people', { defaultValue: { people: [] } });
}
