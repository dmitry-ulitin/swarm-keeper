import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AddAlbumAssetsResult,
  Album,
  AlbumInput,
  AlbumList,
  AlbumNeighbors,
  AlbumPage,
  AlbumPatch,
  RemoveAlbumAssetsResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

const base = (id: string) => `/api/v1/albums/${id}`;

/** The album routes (`/api/v1/albums/...`). Batches over 500 ids are the callers' to split. */
@Injectable({ providedIn: 'root' })
export class AlbumsApi {
  private readonly http = inject(HttpClient);

  async list(): Promise<Album[]> {
    return (await firstValueFrom(this.http.get<AlbumList>('/api/v1/albums'))).albums;
  }

  get(id: string): Promise<Album> {
    return firstValueFrom(this.http.get<Album>(base(id)));
  }

  create(input: AlbumInput): Promise<Album> {
    return firstValueFrom(this.http.post<Album>('/api/v1/albums', input));
  }

  update(id: string, patch: AlbumPatch): Promise<Album> {
    return firstValueFrom(this.http.patch<Album>(base(id), patch));
  }

  async remove(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(base(id)));
  }

  page(id: string, cursor?: string | null): Promise<AlbumPage> {
    const params: Record<string, string> = cursor ? { cursor } : {};
    return firstValueFrom(this.http.get<AlbumPage>(`${base(id)}/assets`, { params }));
  }

  neighbors(id: string, assetId: string): Promise<AlbumNeighbors> {
    return firstValueFrom(this.http.get<AlbumNeighbors>(`${base(id)}/assets/${assetId}/neighbors`));
  }

  add(id: string, ids: string[], share: boolean): Promise<AddAlbumAssetsResult> {
    return firstValueFrom(
      this.http.post<AddAlbumAssetsResult>(`${base(id)}/assets`, { ids, share }),
    );
  }

  removeAssets(id: string, ids: string[]): Promise<RemoveAlbumAssetsResult> {
    return firstValueFrom(
      this.http.post<RemoveAlbumAssetsResult>(`${base(id)}/assets/remove`, { ids }),
    );
  }
}
