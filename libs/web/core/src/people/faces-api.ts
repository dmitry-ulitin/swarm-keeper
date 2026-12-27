import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  FaceAnswer,
  FaceBox,
  FaceGroupPage,
  FaceTarget,
  GroupFacePage,
  MarkedFace,
  PersonCard,
  PersonChoice,
  PhotoFaces,
  RefuseAnswer,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

export type { FaceTarget };
/** Somebody the family knows, or a name nobody has yet. */
export type Who = PersonChoice;
/** A place on the upright photo, in fractions of its sides. */
export type Box = FaceBox;

export interface GroupsQuery {
  /** The nameless groups of one or two faces, instead of the others. */
  rare?: boolean;
  /** Only the suggestion of this person. */
  person?: string;
  cursor?: string;
  limit?: number;
}

const URL = '/api/v1/faces';

/** Faces on photos and answers about them (`/api/v1/faces`), for every feature that shows them. */
@Injectable({ providedIn: 'root' })
export class FacesApi {
  private readonly http = inject(HttpClient);

  /** New faces: suggestions first, then nameless groups, the largest first. */
  groups(query: GroupsQuery = {}): Promise<FaceGroupPage> {
    const asked = Object.entries(query).filter(
      ([, value]) => value !== undefined && value !== false,
    );
    const params: Record<string, string | number | boolean> = Object.fromEntries(asked);
    return firstValueFrom(this.http.get<FaceGroupPage>(`${URL}/groups`, { params }));
  }

  groupFaces(key: string, cursor?: string): Promise<GroupFacePage> {
    const url = `${URL}/groups/${encodeURIComponent(key)}/faces`;
    return firstValueFrom(
      this.http.get<GroupFacePage>(url, { params: cursor === undefined ? {} : { cursor } }),
    );
  }

  ofPhoto(assetId: string): Promise<PhotoFaces> {
    return firstValueFrom(this.http.get<PhotoFaces>(`/api/v1/assets/${assetId}/faces`));
  }

  name(target: FaceTarget, who: Who): Promise<FaceAnswer> {
    return this.answer<FaceAnswer>('name', { ...target, ...who });
  }

  /** A refused suggestion becomes a nameless group: its `key` and `asOf` are for the next answer. */
  refuse(target: FaceTarget, personId: string): Promise<RefuseAnswer> {
    return this.answer<RefuseAnswer>('refuse', { ...target, personId });
  }

  /** Takes the faces off their photos, for everybody. */
  remove(target: FaceTarget): Promise<FaceAnswer> {
    return this.answer<FaceAnswer>('delete', target);
  }

  undo(actionId: string): Promise<void> {
    return firstValueFrom(this.http.post<void>(`${URL}/actions/${actionId}/undo`, null));
  }

  /** Marks by hand a face the archive did not find. */
  mark(assetId: string, box: Box, who: Who): Promise<MarkedFace> {
    return firstValueFrom(
      this.http.post<MarkedFace>(`/api/v1/assets/${assetId}/faces`, { ...box, ...who }),
    );
  }

  /** Shows this face on the person's card; null: the archive picks one. */
  useOnCard(personId: string, faceId: string | null): Promise<PersonCard> {
    return firstValueFrom(this.http.put<PersonCard>(`/api/v1/people/${personId}/face`, { faceId }));
  }

  private answer<T>(what: 'name' | 'refuse' | 'delete', body: object): Promise<T> {
    return firstValueFrom(this.http.post<T>(`${URL}/${what}`, body));
  }
}
