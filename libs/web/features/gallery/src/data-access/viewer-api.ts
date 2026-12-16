import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AssetDetails,
  AssetNeighbors,
  DeleteResult,
  RestoreResult,
  VisibilityResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The viewer's reads (`/api/v1/assets/:id/details`, `/api/v1/assets/:id/neighbors`). */
@Injectable({ providedIn: 'root' })
export class ViewerApi {
  private readonly http = inject(HttpClient);

  details(id: string): Promise<AssetDetails> {
    return firstValueFrom(this.http.get<AssetDetails>(`/api/v1/assets/${id}/details`));
  }

  neighbors(id: string): Promise<AssetNeighbors> {
    return firstValueFrom(this.http.get<AssetNeighbors>(`/api/v1/assets/${id}/neighbors`));
  }

  deleteAssets(ids: string[]): Promise<DeleteResult> {
    return firstValueFrom(this.http.post<DeleteResult>('/api/v1/assets/delete', { ids }));
  }

  setVisibility(ids: string[], visibility: AssetDetails['visibility']): Promise<VisibilityResult> {
    return firstValueFrom(
      this.http.post<VisibilityResult>('/api/v1/assets/visibility', { ids, visibility }),
    );
  }

  restoreAssets(ids: string[]): Promise<RestoreResult> {
    return firstValueFrom(this.http.post<RestoreResult>('/api/v1/assets/restore', { ids }));
  }
}
