import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  DocumentDetail,
  DocumentPage,
  DocumentPatch,
  DocumentTagList,
  KindResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** What a page of documents is asked for; empty filters are left out. */
export interface DocumentQuery {
  cursor?: string | null;
  tag?: string | null;
  person?: string | null;
  q?: string;
}

/** The documents routes (`/api/v1/documents`) and the kind switch. */
@Injectable({ providedIn: 'root' })
export class DocumentsApi {
  private readonly http = inject(HttpClient);

  list(query: DocumentQuery = {}): Promise<DocumentPage> {
    const params: Record<string, string> = {};
    if (query.cursor) params['cursor'] = query.cursor;
    if (query.tag) params['tag'] = query.tag;
    if (query.person) params['person'] = query.person;
    if (query.q) params['q'] = query.q;
    return firstValueFrom(this.http.get<DocumentPage>('/api/v1/documents', { params }));
  }

  tags(): Promise<DocumentTagList> {
    return firstValueFrom(this.http.get<DocumentTagList>('/api/v1/documents/tags'));
  }

  get(id: string): Promise<DocumentDetail> {
    return firstValueFrom(this.http.get<DocumentDetail>(`/api/v1/documents/${id}`));
  }

  update(id: string, patch: DocumentPatch): Promise<DocumentDetail> {
    return firstValueFrom(this.http.patch<DocumentDetail>(`/api/v1/documents/${id}`, patch));
  }

  setKind(ids: string[], kind: 'document' | 'photo'): Promise<KindResult> {
    return firstValueFrom(this.http.post<KindResult>('/api/v1/assets/kind', { ids, kind }));
  }
}
