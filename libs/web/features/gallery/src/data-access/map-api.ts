import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  MapBounds,
  MapCircle,
  MapCircles,
  MapPlace,
  MapSummary,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';
import type { FilterQuery } from './timeline-filter';

export type { MapBounds, MapCircle, MapPlace, MapSummary } from '@swarm-keeper/api-client';

/** The map routes (`/api/v1/map/...`), of the photos and videos that match `query`. */
@Injectable({ providedIn: 'root' })
export class MapApi {
  private readonly http = inject(HttpClient);

  /** How many have a place and how many have none, and where they are. */
  summary(query: FilterQuery = {}): Promise<MapSummary> {
    return firstValueFrom(
      this.http.get<MapSummary>('/api/v1/map/summary', { params: { ...query } }),
    );
  }

  /** The circles of a part of the map at a whole zoom, those with most photos first. */
  async circles(area: MapBounds, zoom: number, query: FilterQuery = {}): Promise<MapCircle[]> {
    const params = { ...query, ...area, zoom };
    return (await firstValueFrom(this.http.get<MapCircles>('/api/v1/map/circles', { params })))
      .circles;
  }

  /** What the place of a circle is called. */
  place(place: string, query: FilterQuery = {}): Promise<MapPlace> {
    return firstValueFrom(
      this.http.get<MapPlace>('/api/v1/map/place', { params: { ...query, place } }),
    );
  }
}
