import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TRANSLOCO_LOADER } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { DOWNLOADS_ROUTES, PRIVATE_FILES_ROUTES } from '@swarm-keeper/feature-downloads';
import { FAMILY_ROUTES } from '@swarm-keeper/feature-family';
import { GALLERY_ROUTES } from '@swarm-keeper/feature-gallery';
import { SETTINGS_ROUTES } from '@swarm-keeper/feature-settings';
import { SHARED_ALBUM_ROUTES } from '@swarm-keeper/feature-shared-album';
import { AuthService, type MeResponse, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui/icons';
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

  describe('/s/:secret, an album for friends', () => {
    /** Goes there as the browser does, and says what was asked of the server on the way. */
    async function visit(address: string, me: MeResponse | null = null) {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          provideHttpClientTesting(),
          provideIcons(),
          provideRouter(appRoutes(false)),
          { provide: TRANSLOCO_LOADER, useValue: { getTranslation: () => of({}) } },
        ],
      });
      const http = TestBed.inject(HttpTestingController);
      if (me) {
        const reading = TestBed.inject(AuthService).refresh();
        http.expectOne('/api/v1/me').flush(me);
        await reading;
      }
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl(address);
      await harness.fixture.whenStable();
      const asked = http.match(() => true).map(({ request }) => request.url);
      return { url: TestBed.inject(Router).url, asked };
    }

    const me: MeResponse = {
      user: {
        id: 'u',
        name: 'Anna',
        email: 'anna@example.com',
        locale: 'en',
        uiSize: 'compact',
        twoFactorEnabled: true,
        hasPassword: true,
      },
      families: [{ id: 'f', name: 'Ivanovs', role: 'owner', memberCount: 2 }],
      activeFamilyId: 'f',
      role: 'owner',
      permissions: [],
      twoFactorRequired: false,
      newcomers: [],
      personId: null,
    };

    it('is outside the shell, loads lazily and has no guard', async () => {
      const routes = appRoutes(false);
      const at = routes.findIndex((route) => route.path === 's/:secret');
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(routes.findIndex((route) => route.path === '' && route.children));
      const route = routes[at]!;
      expect(await (route.loadChildren as () => Promise<unknown>)()).toBe(SHARED_ALBUM_ROUTES);
      for (const one of [route, ...SHARED_ALBUM_ROUTES]) {
        expect([one.canMatch, one.canActivate, one.canActivateChild]).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
      }
    });

    it('opens without a session, and with one', async () => {
      const album = ['/api/v1/links/abc', '/api/v1/links/abc/items'];
      expect(await visit('/s/abc')).toEqual({ url: '/s/abc', asked: album });
      expect(await visit('/s/abc', me)).toEqual({ url: '/s/abc', asked: album });
    });

    it('stays with the album when something is added to the address, or the secret is lost', async () => {
      for (const address of ['/s/abc.', '/s/abc?fbclid=1', '/s/abc/more', '/s/', '/s']) {
        const { url, asked } = await visit(address);
        expect(url).toMatch(/^\/s(\/|$)/);
        expect(asked).toHaveLength(2);
        expect(asked.every((one) => one.startsWith('/api/v1/links/'))).toBe(true);
      }
    });
  });
});
