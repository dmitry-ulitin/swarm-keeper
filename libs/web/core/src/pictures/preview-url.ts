/** The address of an asset's preview, as web-ui's `pictureUrl` gives it: this may not import that. */
export const previewUrl = (id: string, version: number): string =>
  `/api/v1/assets/${id}/preview${version ? `?v=${version}` : ''}`;
