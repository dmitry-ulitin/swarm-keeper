import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { DepartedFiles, Export } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

const base = (familyId: string) => `/api/v1/departed/${encodeURIComponent(familyId)}`;

/** The private files the caller left in a family they are no longer in. */
@Injectable({ providedIn: 'root' })
export class DepartedApi {
  private readonly http = inject(HttpClient);

  create(familyId: string): Promise<Export> {
    return firstValueFrom(this.http.post<Export>(`${base(familyId)}/export`, null));
  }

  async cancel(familyId: string): Promise<void> {
    await firstValueFrom(this.http.delete(`${base(familyId)}/export`));
  }

  partUrl(familyId: string, n: number): string {
    return `${base(familyId)}/export/parts/${n}/file`;
  }
}

/** `GET /api/v1/departed/:familyId`. Call in an injection context. */
export function departedResource(familyId: string) {
  return httpResource<DepartedFiles>(() => base(familyId));
}
