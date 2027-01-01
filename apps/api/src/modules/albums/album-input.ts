import { BadRequestException } from '@nestjs/common';
import { type Visibility, isUuid } from '../assets/index.js';

/** Album titles are typed by people: trimmed, 1 to 200 characters. */
export const MAX_TITLE = 200;

const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

export function parseTitle(value: unknown): string {
  if (typeof value !== 'string') throw invalid('title');
  const title = value.trim();
  if (title.length === 0 || title.length > MAX_TITLE) throw invalid('title');
  return title;
}

export function parseVisibility(value: unknown): Visibility {
  if (value !== 'private' && value !== 'family') throw invalid('visibility');
  return value;
}

export interface AlbumInput {
  title: string;
  visibility: Visibility;
}

export function parseAlbumInput(body: unknown): AlbumInput {
  const b = (body ?? {}) as Record<string, unknown>;
  return { title: parseTitle(b['title']), visibility: parseVisibility(b['visibility']) };
}

export interface AlbumPatch {
  title?: string;
  visibility?: Visibility;
  /** With `visibility: 'family'`: the caller agrees to show their private photos in the album. */
  share: boolean;
  coverAssetId?: string;
}

/** At least one of title, visibility and coverAssetId. */
export function parseAlbumPatch(body: unknown): AlbumPatch {
  const b = (body ?? {}) as Record<string, unknown>;
  const patch: AlbumPatch = { share: false };
  if (b['title'] !== undefined) patch.title = parseTitle(b['title']);
  if (b['visibility'] !== undefined) patch.visibility = parseVisibility(b['visibility']);
  patch.share = parseShare(body);
  if (b['coverAssetId'] !== undefined) {
    const id = b['coverAssetId'];
    if (typeof id !== 'string' || !isUuid(id)) throw invalid('coverAssetId');
    patch.coverAssetId = id.toLowerCase();
  }
  if (patch.title === undefined && patch.visibility === undefined && !patch.coverAssetId) {
    throw invalid('body');
  }
  return patch;
}

/** The optional `share` flag of a request body. */
export function parseShare(body: unknown): boolean {
  const share = (body as { share?: unknown } | null)?.share;
  if (share === undefined) return false;
  if (typeof share !== 'boolean') throw invalid('share');
  return share;
}
