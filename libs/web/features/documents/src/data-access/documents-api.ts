import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  DocumentDetail,
  DocumentPage,
  DocumentPatch,
  DocumentTagList,
  KindResult,
  TagRenameResult,
  RestoreResult,
  DeleteResult,
  VisibilityResult,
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

  /** Renames a tag on the documents the caller sees; another tag's name merges them. */
  renameTag(from: string, to: string): Promise<TagRenameResult> {
    return firstValueFrom(
      this.http.post<TagRenameResult>('/api/v1/documents/tags/rename', { from, to }),
    );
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

  setVisibility(ids: string[], visibility: 'private' | 'family'): Promise<VisibilityResult> {
    return firstValueFrom(
      this.http.post<VisibilityResult>('/api/v1/assets/visibility', { ids, visibility }),
    );
  }

  /** Moves the caller's documents to the trash. */
  trash(ids: string[]): Promise<DeleteResult> {
    return firstValueFrom(this.http.post<DeleteResult>('/api/v1/assets/delete', { ids }));
  }

  restore(ids: string[]): Promise<RestoreResult> {
    return firstValueFrom(this.http.post<RestoreResult>('/api/v1/assets/restore', { ids }));
  }
}

/** The tags on documents the caller sees, most used first. Call in an injection context. */
export function tagsResource() {
  return httpResource<DocumentTagList>(() => '/api/v1/documents/tags', {
    defaultValue: { tags: [] },
  });
}

/** `GET /api/v1/documents/:id` for the id `id()` gives. Call in an injection context. */
export function documentResource(id: () => string | undefined) {
  return httpResource<DocumentDetail>(() => {
    const value = id();
    return value ? `/api/v1/documents/${encodeURIComponent(value)}` : undefined;
  });
}
