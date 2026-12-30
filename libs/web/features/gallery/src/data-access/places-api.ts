import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AssetsPlaceSummary,
  PlaceChange,
  PlaceChangeResult,
  PlaceNames,
  PlacePoint,
  TownList,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

export type {
  AssetsPlaceSummary,
  PlaceChange,
  PlaceNames,
  PlacePoint,
} from '@swarm-keeper/api-client';
export type Town = TownList['towns'][number];
export type PlaceSuggestion = AssetsPlaceSummary['suggestions'][number];

/** Places given by hand, and the names to give them by. */
@Injectable({ providedIn: 'root' })
export class PlacesApi {
  private readonly http = inject(HttpClient);

  /** Towns by the beginning of a name, ten at most: called exactly so first, then the largest. */
  async towns(q: string): Promise<Town[]> {
    const params = { q };
    return (await firstValueFrom(this.http.get<TownList>('/api/v1/map/towns', { params }))).towns;
  }

  /** What a photo taken at this point would be said to be taken in. */
  name({ latitude, longitude }: PlacePoint): Promise<PlaceNames> {
    const params = { latitude, longitude };
    return firstValueFrom(this.http.get<PlaceNames>('/api/v1/map/name', { params }));
  }

  /** How many of these photos (at most 500) have a place, and what the same day suggests. */
  summary(ids: readonly string[]): Promise<AssetsPlaceSummary> {
    return firstValueFrom(
      this.http.post<AssetsPlaceSummary>('/api/v1/assets/place/summary', { ids }),
    );
  }

  /** Gives and takes away places of at most 500 photos in all: of all of them, or none. */
  change(changes: readonly PlaceChange[], onlyMissing: boolean): Promise<PlaceChangeResult> {
    return firstValueFrom(
      this.http.post<PlaceChangeResult>('/api/v1/assets/place', { changes, onlyMissing }),
    );
  }
}
