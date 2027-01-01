import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  DeleteResult,
  DocumentDetail,
  FavoriteResult,
  KindResult,
  RestoreResult,
  SplitResult,
  TimelineCovers,
  TimelineItem,
  TimelinePage,
  TimelineSummary,
  VisibilityResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';
import type { FilterQuery } from './timeline-filter';

/** The longest page the server gives. */
const PAGE_LIMIT = 500;

/** The timeline routes (`/api/v1/timeline`, `/api/v1/assets/...`). */
@Injectable({ providedIn: 'root' })
export class TimelineApi {
  private readonly http = inject(HttpClient);

  /** One page of a month (`YYYY-MM`), as long as the server allows, of what matches `query`. */
  monthPage(month: string, cursor: string | null, query: FilterQuery = {}): Promise<TimelinePage> {
    const params = { month, limit: PAGE_LIMIT, ...query, ...(cursor && { cursor }) };
    return firstValueFrom(this.http.get<TimelinePage>('/api/v1/timeline', { params }));
  }

  summary(query: FilterQuery = {}): Promise<TimelineSummary> {
    return firstValueFrom(
      this.http.get<TimelineSummary>('/api/v1/timeline/summary', { params: { ...query } }),
    );
  }

  /** The asset that stands for each year and month of what matches `query`. */
  covers(query: FilterQuery = {}): Promise<TimelineCovers> {
    return firstValueFrom(
      this.http.get<TimelineCovers>('/api/v1/timeline/covers', { params: { ...query } }),
    );
  }

  asset(id: string): Promise<TimelineItem> {
    return firstValueFrom(this.http.get<TimelineItem>(`/api/v1/assets/${id}`));
  }

  /** Moves assets to the trash: all of them, or none (at most 500 ids). */
  deleteAssets(ids: string[]): Promise<DeleteResult> {
    return firstValueFrom(this.http.post<DeleteResult>('/api/v1/assets/delete', { ids }));
  }

  /**
   * Changes who sees the caller's own assets: all of them, or none (at most 500 ids). Photos that
   * would leave family albums are refused, unless `leaveAlbums`.
   */
  setVisibility(
    ids: string[],
    visibility: TimelineItem['visibility'],
    leaveAlbums: boolean,
  ): Promise<VisibilityResult> {
    const body = { ids, visibility, ...(leaveAlbums && { leaveAlbums }) };
    return firstValueFrom(this.http.post<VisibilityResult>('/api/v1/assets/visibility', body));
  }

  /** Marks the caller's own favorites, or takes the marks off: all of them, or none (at most 500 ids). */
  setFavorite(ids: string[], favorite: boolean): Promise<FavoriteResult> {
    return firstValueFrom(
      this.http.post<FavoriteResult>('/api/v1/assets/favorite', { ids, favorite }),
    );
  }

  /** Brings assets back from the trash (at most 500 ids). */
  restoreAssets(ids: string[]): Promise<RestoreResult> {
    return firstValueFrom(this.http.post<RestoreResult>('/api/v1/assets/restore', { ids }));
  }

  /** Joins the caller's own photos into one document of several pages, in the order of shooting. */
  join(assetIds: string[]): Promise<DocumentDetail> {
    return firstValueFrom(this.http.post<DocumentDetail>('/api/v1/documents/join', { assetIds }));
  }

  /** Takes a document of several pages apart: every page is again what it was. */
  split(id: string): Promise<SplitResult> {
    return firstValueFrom(this.http.post<SplitResult>(`/api/v1/documents/${id}/split`, {}));
  }

  /** Makes the caller's own photos documents, or documents photos: all of them, or none. */
  setKind(ids: string[], kind: 'photo' | 'document'): Promise<KindResult> {
    return firstValueFrom(this.http.post<KindResult>('/api/v1/assets/kind', { ids, kind }));
  }
}
