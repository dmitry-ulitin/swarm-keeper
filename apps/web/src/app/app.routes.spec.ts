import { describe, expect, it } from 'vitest';
import { DOWNLOADS_ROUTES, PRIVATE_FILES_ROUTES } from '@swarm-keeper/feature-downloads';
import { FAMILY_ROUTES } from '@swarm-keeper/feature-family';
import { GALLERY_ROUTES } from '@swarm-keeper/feature-gallery';
import { SETTINGS_ROUTES } from '@swarm-keeper/feature-settings';
import { appRoutes } from './app.routes';

const shell = () => appRoutes(false).find((route) => route.path === '' && route.children);
const settings = () => shell()?.children?.find((route) => route.path === 'settings');

describe('appRoutes', () => {
  it('puts every signed-in page under the shell, the gallery last: its empty path matches anything', async () => {
    expect(shell()?.canMatch).toHaveLength(1);
    expect(shell()?.children?.map((route) => route.path)).toEqual([
      'settings',
      'upload',
      'documents',
      'people',
      'tags',
      'trash',
      'private-files/:familyId',
      'family/members',
      '',
    ]);
    const gallery = shell()?.children?.at(-1)?.loadChildren as () => Promise<unknown>;
    expect(await gallery()).toBe(GALLERY_ROUTES);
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

  it('/private-files needs no active family: its visitor has left it', async () => {
    const route = shell()?.children?.find((r) => r.path === 'private-files/:familyId');
    expect(route?.canMatch).toBeUndefined();
    expect(await (route?.loadChildren as () => Promise<unknown>)()).toBe(PRIVATE_FILES_ROUTES);
    expect(PRIVATE_FILES_ROUTES.every((r) => r.canMatch === undefined)).toBe(true);
  });

  it('/family/members lands on /settings/family', () => {
    const old = shell()?.children?.find((route) => route.path === 'family/members');
    expect(old).toMatchObject({ redirectTo: '/settings/family', pathMatch: 'full' });
  });
});
