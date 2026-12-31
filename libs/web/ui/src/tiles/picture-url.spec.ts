import { describe, expect, it } from 'vitest';
import { pictureUrl } from './picture-url';

describe('pictureUrl', () => {
  it('is the stable address of a picture nobody changed', () => {
    expect(pictureUrl('a', 'thumb', 0, 256)).toBe('/api/v1/assets/a/thumb?size=256');
    expect(pictureUrl('a', 'preview', 0)).toBe('/api/v1/assets/a/preview');
    expect(pictureUrl('a', 'file', 0)).toBe('/api/v1/assets/a/file');
  });

  it('is another one for every version since', () => {
    expect(pictureUrl('a', 'thumb', 2, 512)).toBe('/api/v1/assets/a/thumb?size=512&v=2');
    expect(pictureUrl('a', 'preview', 2)).toBe('/api/v1/assets/a/preview?v=2');
    expect(pictureUrl('a', 'file', 3)).toBe('/api/v1/assets/a/file?v=3');
  });
});
