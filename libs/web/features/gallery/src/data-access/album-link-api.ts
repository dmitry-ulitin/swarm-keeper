import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { AlbumLink } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

const link = (albumId: string) => `/api/v1/albums/${albumId}/link`;

/** The link of an album (`/api/v1/albums/:id/link`). Its address is the server's to make. */
@Injectable({ providedIn: 'root' })
export class AlbumLinkApi {
  private readonly http = inject(HttpClient);

  get(albumId: string): Promise<AlbumLink> {
    return firstValueFrom(this.http.get<AlbumLink>(link(albumId)));
  }

  /** An album already open keeps its link. */
  open(albumId: string): Promise<AlbumLink> {
    return firstValueFrom(this.http.post<AlbumLink>(link(albumId), null));
  }

  replace(albumId: string): Promise<AlbumLink> {
    return firstValueFrom(this.http.post<AlbumLink>(`${link(albumId)}/replace`, null));
  }

  async close(albumId: string): Promise<void> {
    await firstValueFrom(this.http.delete(link(albumId)));
  }
}
