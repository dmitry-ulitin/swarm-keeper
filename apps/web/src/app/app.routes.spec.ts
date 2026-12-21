import { describe, expect, it } from 'vitest';
import { DOWNLOADS_ROUTES } from '@swarm-keeper/feature-downloads';
import { FAMILY_ROUTES } from '@swarm-keeper/feature-family';
import { SETTINGS_ROUTES } from '@swarm-keeper/feature-settings';
import { appRoutes } from './app.routes';

const shell = () => appRoutes(false).find((route) => route.path === '' && route.children);
const settings = () => shell()?.children?.find((route) => route.path === 'settings');

describe('appRoutes', () => {
  it('puts albums, an album, home, settings, upload, documents, people, tags, trash and the old members link under the signed-in shell', () => {
    expect(shell()?.canMatch).toHaveLength(1);
    expect(shell()?.children?.map((route) => route.path)).toEqual([
      'albums',
      'albums/:albumId',
      '',
      'settings',
      'upload',
      'documents',
      'people',
      'tags',
      'trash',
      'family/members',
    ]);
  });

  it('/settings opens Profile', () => {
    const first = settings()?.children?.[0];
    expect(first).toMatchObject({ path: '', pathMatch: 'full', redirectTo: 'profile' });
  });

  it('/settings/family and /settings/downloads come from their features, the rest from settings', async () => {
    const children = settings()?.children ?? [];
    expect(children.map((route) => route.path)).toEqual(['', 'family', 'downloads', '']);
    const load = (i: number) => (children[i]?.loadChildren as () => Promise<unknown>)();
    expect(await load(1)).toBe(FAMILY_ROUTES);
    expect(await load(2)).toBe(DOWNLOADS_ROUTES);
    expect(await load(3)).toBe(SETTINGS_ROUTES);
  });

  it('/family/members lands on /settings/family', () => {
    const old = shell()?.children?.find((route) => route.path === 'family/members');
    expect(old).toMatchObject({ redirectTo: '/settings/family', pathMatch: 'full' });
  });
});
