import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { GuestAlbum, GuestPage, GuestView, GuestZip } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** Where everything of one link is; the secret is whatever stood in the address of the page. */
export const linkUrl = (secret: string) => `/api/v1/links/${encodeURIComponent(secret)}`;

/**
 * The one answer about a link that never was, is closed or replaced, or was damaged on its way, and
 * about an item friends do not see.
 */
export const isMissing = (error: unknown) => (error as { status?: number } | null)?.status === 404;

/** The routes for friends without an account (`/api/v1/links/:secret/...`). */
@Injectable({ providedIn: 'root' })
export class GuestApi {
  private readonly http = inject(HttpClient);

  album(secret: string): Promise<GuestAlbum> {
    return firstValueFrom(this.http.get<GuestAlbum>(linkUrl(secret)));
  }

  page(secret: string, cursor?: string | null): Promise<GuestPage> {
    const params: Record<string, string> = cursor ? { cursor } : {};
    return firstValueFrom(this.http.get<GuestPage>(`${linkUrl(secret)}/items`, { params }));
  }

  item(secret: string, id: string): Promise<GuestView> {
    return firstValueFrom(this.http.get<GuestView>(`${linkUrl(secret)}/items/${id}`));
  }

  /** Asks for the ZIP of the whole album; all friends share one. */
  prepareZip(secret: string): Promise<GuestZip> {
    return firstValueFrom(this.http.post<GuestZip>(`${linkUrl(secret)}/zip`, {}));
  }

  zip(secret: string, id: string): Promise<GuestZip> {
    return firstValueFrom(this.http.get<GuestZip>(`${linkUrl(secret)}/zip/${id}`));
  }

  /** The address the browser downloads a ready ZIP from. */
  zipUrl(secret: string, id: string): string {
    return `${linkUrl(secret)}/zip/${id}/file`;
  }
}
