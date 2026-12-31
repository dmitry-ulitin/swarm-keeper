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
