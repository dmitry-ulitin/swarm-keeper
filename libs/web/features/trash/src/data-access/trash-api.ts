import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { EmptyResult, PurgeResult, RestoreResult, TrashPage } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The trash routes (`/api/v1/trash`, `/api/v1/assets/restore`). */
@Injectable({ providedIn: 'root' })
export class TrashApi {
  private readonly http = inject(HttpClient);

  page(cursor?: string | null): Promise<TrashPage> {
    const params: Record<string, string> = cursor ? { cursor } : {};
    return firstValueFrom(this.http.get<TrashPage>('/api/v1/trash', { params }));
  }

  restore(ids: string[]): Promise<RestoreResult> {
    return firstValueFrom(this.http.post<RestoreResult>('/api/v1/assets/restore', { ids }));
  }

  purge(ids: string[]): Promise<PurgeResult> {
    return firstValueFrom(this.http.post<PurgeResult>('/api/v1/trash/purge', { ids }));
  }

  empty(): Promise<EmptyResult> {
    return firstValueFrom(this.http.post<EmptyResult>('/api/v1/trash/empty', {}));
  }
}
