import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { TimelineItem, TimelinePage, TimelineSummary } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The timeline routes (`/api/v1/timeline`, `/api/v1/assets/:id`). */
@Injectable({ providedIn: 'root' })
export class TimelineApi {
  private readonly http = inject(HttpClient);

  page(cursor?: string | null): Promise<TimelinePage> {
    const params: Record<string, string> = cursor ? { cursor } : {};
    return firstValueFrom(this.http.get<TimelinePage>('/api/v1/timeline', { params }));
  }

  summary(): Promise<TimelineSummary> {
    return firstValueFrom(this.http.get<TimelineSummary>('/api/v1/timeline/summary'));
  }

  asset(id: string): Promise<TimelineItem> {
    return firstValueFrom(this.http.get<TimelineItem>(`/api/v1/assets/${id}`));
  }
}
