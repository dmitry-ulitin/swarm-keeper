import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AlbumNeighbors,
  AssetDetails,
  AssetNeighbors,
  DeleteResult,
  KindResult,
  RestoreResult,
  VisibilityResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';
import type { FilterQuery } from './timeline-filter';

/** Neighbours in the timeline, or in an album with the caller's rights there. */
export type ViewerNeighbors = AssetNeighbors | AlbumNeighbors;

/** The viewer's reads and actions (`/api/v1/assets/:id/...`, `/api/v1/albums/:id/...`). */
@Injectable({ providedIn: 'root' })
export class ViewerApi {
  private readonly http = inject(HttpClient);

  details(id: string): Promise<AssetDetails> {
    return firstValueFrom(this.http.get<AssetDetails>(`/api/v1/assets/${id}/details`));
  }

  /**
   * In the timeline's order, among what matches `query`, or in an album's (which also says what
   * the caller may do there and knows no filter).
   */
  neighbors(
    id: string,
    albumId: string | null = null,
    query: FilterQuery = {},
  ): Promise<ViewerNeighbors> {
    return firstValueFrom(
      albumId
        ? this.http.get<AlbumNeighbors>(`/api/v1/albums/${albumId}/assets/${id}/neighbors`)
        : this.http.get<AssetNeighbors>(`/api/v1/assets/${id}/neighbors`, {
            params: { ...query },
          }),
    );
  }

  async removeFromAlbum(albumId: string, id: string): Promise<void> {
    await firstValueFrom(this.http.post(`/api/v1/albums/${albumId}/assets/remove`, { ids: [id] }));
  }

  async makeCover(albumId: string, id: string): Promise<void> {
    await firstValueFrom(this.http.patch(`/api/v1/albums/${albumId}`, { coverAssetId: id }));
  }

  deleteAssets(ids: string[]): Promise<DeleteResult> {
    return firstValueFrom(this.http.post<DeleteResult>('/api/v1/assets/delete', { ids }));
  }

  /**
   * Changes who sees the caller's own assets: all of them, or none (at most 500 ids). Photos that
   * would leave family albums are refused, unless `leaveAlbums`.
   */
  setVisibility(
    ids: string[],
    visibility: AssetDetails['visibility'],
    leaveAlbums: boolean,
  ): Promise<VisibilityResult> {
    const body = { ids, visibility, ...(leaveAlbums && { leaveAlbums }) };
    return firstValueFrom(this.http.post<VisibilityResult>('/api/v1/assets/visibility', body));
  }

  restoreAssets(ids: string[]): Promise<RestoreResult> {
    return firstValueFrom(this.http.post<RestoreResult>('/api/v1/assets/restore', { ids }));
  }

  /** Sets the description of a photo or a video, or takes it away. */
  describe(id: string, description: string | null): Promise<AssetDetails> {
    return firstValueFrom(this.http.patch<AssetDetails>(`/api/v1/assets/${id}`, { description }));
  }

  /** Makes the caller's own photos documents, or documents photos: all of them, or none. */
  setKind(ids: string[], kind: 'photo' | 'document'): Promise<KindResult> {
    return firstValueFrom(this.http.post<KindResult>('/api/v1/assets/kind', { ids, kind }));
  }
}
