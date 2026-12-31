import { previewUrl } from '@swarm-keeper/web-core';
import { pictureUrl } from '@swarm-keeper/web-ui';
import { expect, it } from 'vitest';

it('a preview loaded ahead is the one shown', () => {
  for (const version of [0, 2]) {
    expect(previewUrl('a', version)).toBe(pictureUrl('a', 'preview', version));
  }
});
