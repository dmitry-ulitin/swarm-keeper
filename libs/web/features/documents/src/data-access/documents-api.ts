import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  DocumentDetail,
  DocumentPage,
  DocumentPatch,
  DocumentTagList,
  KindResult,
  RestoreResult,
  DeleteResult,
  SplitResult,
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

  get(id: string): Promise<DocumentDetail> {
    return firstValueFrom(this.http.get<DocumentDetail>(`/api/v1/documents/${id}`));
  }

  update(id: string, patch: DocumentPatch): Promise<DocumentDetail> {
    return firstValueFrom(this.http.patch<DocumentDetail>(`/api/v1/documents/${id}`, patch));
  }

  /** The caller's own documents of one picture: those that can become pages. */
  joinable(q = '', cursor: string | null = null): Promise<DocumentPage> {
    const params: Record<string, string> = { joinable: 'true' };
    if (q) params['q'] = q;
    if (cursor) params['cursor'] = cursor;
    return firstValueFrom(this.http.get<DocumentPage>('/api/v1/documents', { params }));
  }

  /** Puts pictures into the document, at the end or at number `at`. The answer's id may be another. */
  addPages(id: string, assetIds: string[], at?: number): Promise<DocumentDetail> {
    const body = at === undefined ? { assetIds } : { assetIds, at };
    return firstValueFrom(this.http.post<DocumentDetail>(`/api/v1/documents/${id}/pages`, body));
  }

  /** `assetIds`: all the pages, in their new order. */
  orderPages(id: string, assetIds: string[]): Promise<DocumentDetail> {
    const url = `/api/v1/documents/${id}/pages`;
    return firstValueFrom(this.http.put<DocumentDetail>(url, { assetIds }));
  }

  /** The page goes back to where it was. With one page left the answer is that picture's document. */
  takeOutPage(id: string, pageId: string): Promise<DocumentDetail> {
    const url = `/api/v1/documents/${id}/pages/${pageId}`;
    return firstValueFrom(this.http.delete<DocumentDetail>(url));
  }

  /** Several pages, one after another; the last answer. */
  async takeOutPages(id: string, pageIds: readonly string[]): Promise<DocumentDetail> {
    let doc = { id } as DocumentDetail;
    for (const pageId of pageIds) doc = await this.takeOutPage(doc.id, pageId);
    return doc;
  }

  /** Every page goes back to where it was; the document is no more. */
  split(id: string): Promise<SplitResult> {
    return firstValueFrom(this.http.post<SplitResult>(`/api/v1/documents/${id}/split`, {}));
  }

  /** Asks for a document's PDF again after it failed. */
  retryPdf(id: string): Promise<DocumentDetail> {
    return firstValueFrom(this.http.post<DocumentDetail>(`/api/v1/documents/${id}/pdf`, {}));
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

/** `GET /api/v1/documents/:id` for the id `id()` gives. Call in an injection context. */
export function documentResource(id: () => string | undefined) {
  return httpResource<DocumentDetail>(() => {
    const value = id();
    return value ? `/api/v1/documents/${encodeURIComponent(value)}` : undefined;
  });
}
