import { HttpClient, HttpEventType } from '@angular/common/http';
import { Injectable, InjectionToken, inject } from '@angular/core';
import type {
  PartUrl,
  UploadInitRequest,
  UploadInitResult,
  UploadPartsResult,
  UploadStatus,
  VisibilityResult,
} from '@swarm-keeper/api-client';
import { filter, firstValueFrom, map, tap } from 'rxjs';

/** The upload protocol (`/api/v1/uploads`) and the PUT of a part to its presigned URL. */
export interface UploadApi {
  init(body: UploadInitRequest): Promise<UploadInitResult>;
  parts(uploadId: string, partNumbers: number[]): Promise<PartUrl[]>;
  complete(uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<UploadStatus>;
  status(uploadId: string): Promise<UploadStatus>;
  /** PUTs one part; resolves with its ETag. */
  putPart(url: string, body: Blob, onProgress: (sent: number) => void): Promise<string>;
  /** Changes who sees the caller's own assets (at most 500 ids). */
  setVisibility(ids: string[], visibility: 'private' | 'family'): Promise<VisibilityResult>;
}

@Injectable({ providedIn: 'root' })
export class HttpUploadApi implements UploadApi {
  private readonly http = inject(HttpClient);

  init(body: UploadInitRequest): Promise<UploadInitResult> {
    return firstValueFrom(this.http.post<UploadInitResult>('/api/v1/uploads', body));
  }

  async parts(uploadId: string, partNumbers: number[]): Promise<PartUrl[]> {
    const res = await firstValueFrom(
      this.http.post<UploadPartsResult>(`/api/v1/uploads/${uploadId}/parts`, { partNumbers }),
    );
    return res.parts;
  }

  complete(uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<UploadStatus> {
    return firstValueFrom(
      this.http.post<UploadStatus>(`/api/v1/uploads/${uploadId}/complete`, { parts }),
    );
  }

  status(uploadId: string): Promise<UploadStatus> {
    return firstValueFrom(this.http.get<UploadStatus>(`/api/v1/uploads/${uploadId}`));
  }

  setVisibility(ids: string[], visibility: 'private' | 'family'): Promise<VisibilityResult> {
    return firstValueFrom(
      this.http.post<VisibilityResult>('/api/v1/assets/visibility', { ids, visibility }),
    );
  }

  putPart(url: string, body: Blob, onProgress: (sent: number) => void): Promise<string> {
    return firstValueFrom(
      this.http.put(url, body, { observe: 'events', reportProgress: true }).pipe(
        tap((event) => {
          if (event.type === HttpEventType.UploadProgress) onProgress(event.loaded);
        }),
        filter((event) => event.type === HttpEventType.Response),
        map((event) => event.headers.get('ETag') ?? ''),
      ),
    );
  }
}

export const UPLOAD_API = new InjectionToken<UploadApi>('UPLOAD_API', {
  providedIn: 'root',
  factory: () => inject(HttpUploadApi),
});
