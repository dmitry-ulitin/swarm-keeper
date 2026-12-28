import { HttpClient, httpResource } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  TagChangeResult,
  TagCounts,
  TagList,
  TagsRenameResult,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

const URL = '/api/v1/tags';

/** The family's tags, the same on photos, videos and documents. */
@Injectable({ providedIn: 'root' })
export class TagsApi {
  private readonly http = inject(HttpClient);

  /** Those on what the caller sees, most used first. */
  list(): Promise<TagList> {
    return firstValueFrom(this.http.get<TagList>(URL));
  }

  /** The tags on these photos and videos (at most 500), and on how many of them each is. */
  counts(ids: readonly string[]): Promise<TagCounts> {
    return firstValueFrom(this.http.post<TagCounts>('/api/v1/assets/tags/counts', { ids }));
  }

  /** Adds and removes tags on photos and videos (at most 500): on all of them, or none. */
  change(
    ids: readonly string[],
    { add, remove }: { add: readonly string[]; remove: readonly string[] },
  ): Promise<TagChangeResult> {
    return firstValueFrom(
      this.http.post<TagChangeResult>('/api/v1/assets/tags', { ids, add, remove }),
    );
  }

  /** Renames a tag on all the caller sees; another tag's name merges the two. */
  rename(from: string, to: string): Promise<TagsRenameResult> {
    return firstValueFrom(this.http.post<TagsRenameResult>(`${URL}/rename`, { from, to }));
  }
}

/** The tags on what the caller sees, most used first. Call in an injection context. */
export function allTagsResource() {
  return httpResource<TagList>(() => URL, { defaultValue: { tags: [] } });
}
