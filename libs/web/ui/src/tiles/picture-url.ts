import { InjectionToken } from '@angular/core';

/** Where pictures come from; a page for guests provides its own. */
export interface PictureSource {
  picture(
    id: string,
    what: 'thumb' | 'preview' | 'file',
    version: number,
    size?: 256 | 512,
  ): string;
  video(id: string): string;
}

/** The archive's own addresses, unless a page says otherwise. */
export const PICTURE_SOURCE = new InjectionToken<PictureSource>('PICTURE_SOURCE', {
  providedIn: 'root',
  factory: () => ({
    picture: pictureUrl,
    video: (id) => `/api/v1/assets/${id}/video`,
  }),
});

/**
 * The address of an asset's picture: a thumbnail (with its `size`), the preview, or the whole file.
 * The browser keeps a preview for most of an hour, so a picture that was changed, by its `version`,
 * has another address. `previewUrl` of web-core gives the same for what may not import this.
 */
export function pictureUrl(
  id: string,
  what: 'thumb' | 'preview' | 'file',
  version: number,
  size?: 256 | 512,
): string {
  const query = [...(size ? [`size=${size}`] : []), ...(version ? [`v=${version}`] : [])];
  return `/api/v1/assets/${id}/${what}${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/**
 * The address of a face's picture. A turned photo has the face elsewhere, so it goes by the
 * `version` of the photo the face is on.
 */
export function faceUrl(id: string, version: number): string {
  return `/api/v1/faces/${id}/picture${version ? `?v=${version}` : ''}`;
}
