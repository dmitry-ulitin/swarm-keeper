import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ArchiveEstimate, Export, ExportEstimate, ExportList } from '@swarm-keeper/api-client';
import type { DownloadTarget } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';

const BASE = '/api/v1/exports';

/** Everything of one's own, or the family's archive. */
export type ArchiveKind = 'mine' | 'family';

/** The caller's ZIP downloads. */
@Injectable({ providedIn: 'root' })
export class ExportsApi {
  private readonly http = inject(HttpClient);

  estimate(target: DownloadTarget): Promise<ExportEstimate> {
    return firstValueFrom(this.http.post<ExportEstimate>(`${BASE}/estimate`, target));
  }

  create(target: DownloadTarget, format: Export['format']): Promise<Export> {
    return firstValueFrom(this.http.post<Export>(BASE, { ...target, format }));
  }

  estimateArchive(kind: ArchiveKind): Promise<ArchiveEstimate> {
    return firstValueFrom(this.http.post<ArchiveEstimate>(`${BASE}/${kind}/estimate`, null));
  }

  createArchive(kind: ArchiveKind): Promise<Export> {
    return firstValueFrom(this.http.post<Export>(`${BASE}/${kind}`, null));
  }

  list(): Promise<ExportList> {
    return firstValueFrom(this.http.get<ExportList>(BASE));
  }

  get(id: string): Promise<Export> {
    return firstValueFrom(this.http.get<Export>(`${BASE}/${id}`));
  }

  async remove(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`${BASE}/${id}`));
  }

  /** The ZIP itself: a redirect to storage, served as an attachment. */
  fileUrl(id: string): string {
    return `${BASE}/${id}/file`;
  }

  /** One part of an archive export. */
  partUrl(id: string, n: number): string {
    return `${BASE}/${id}/parts/${n}/file`;
  }
}

/** `GET /api/v1/exports`: the caller's exports, newest first. Call in an injection context. */
export function exportsResource() {
  return httpResource<ExportList>(() => BASE);
}
