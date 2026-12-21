import { readFileSync } from 'node:fs';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthService, type MeResponse, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { Shell, isWide, navSection } from './shell';

const ME: MeResponse = {
  user: {
    id: 'u1',
    name: 'Дмитрий',
    email: 'owner@example.test',
    locale: 'ru',
    uiSize: 'compact',
    twoFactorEnabled: true,
    hasPassword: true,
    birthday: null,
  },
  families: [{ id: 'f1', name: 'Ивановы', role: 'owner' }],
  activeFamilyId: 'f1',
  role: 'owner',
  permissions: ['member:create'],
  twoFactorRequired: false,
};

function fakeAuth(me: MeResponse) {
  const state = signal<MeResponse | null>(me);
  return {
    user: () => state()?.user ?? null,
    permissions: () => state()?.permissions ?? [],
    activeFamily: () => state()?.families.find((f) => f.id === state()?.activeFamilyId) ?? null,
    signOut: vi.fn(async () => undefined),
  };
}

async function render(me: MeResponse) {
  const auth = fakeAuth(me);
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      { provide: AuthService, useValue: auth },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(Shell);
  await fixture.whenStable();
  (fixture.nativeElement.querySelector('[data-test="user-menu"]') as HTMLElement).click();
  await fixture.whenStable();
  return { auth, navigate, fixture, menu: () => document.querySelector('.mat-mdc-menu-panel') };
}

describe('Shell', () => {
  it('shows the initial and opens a menu with the name and email', async () => {
    const { fixture, menu } = await render(ME);
    expect(fixture.nativeElement.querySelector('[data-test="user-menu"]')?.textContent).toContain(
      'Д',
    );
    expect(menu()?.textContent).toContain('Дмитрий');
    expect(menu()?.textContent).toContain('owner@example.test');
  });

  it('offers Settings, not Security, in the menu', async () => {
    const { menu } = await render(ME);
    const settings = menu()?.querySelector('[data-test="menu-settings"]');
    expect(settings?.getAttribute('href')).toBe('/settings');
    expect(menu()?.querySelector('[data-test="menu-security"]')).toBeNull();
  });

  it('has no Members item: the members live under Settings → Family', async () => {
    const { menu } = await render(ME);
    expect(menu()?.querySelector('[data-test="menu-members"]')).toBeNull();
    expect(menu()?.querySelector('[data-test="sign-out"]')).not.toBeNull();
  });

  it('offers the Trash to whoever may delete, not to a viewer', async () => {
    const member = await render({
      ...ME,
      role: 'member',
      permissions: ['asset:read', 'asset:create', 'asset:delete'],
    });
    expect(member.menu()?.querySelector('[data-test="menu-trash"]')?.getAttribute('href')).toBe(
      '/trash',
    );
    TestBed.resetTestingModule();
    const viewer = await render({ ...ME, role: 'viewer', permissions: ['asset:read'] });
    expect(viewer.menu()?.querySelector('[data-test="menu-trash"]')).toBeNull();
  });

  it('signs out and goes to /login', async () => {
    const { auth, navigate, fixture, menu } = await render(ME);
    (menu()?.querySelector('[data-test="sign-out"]') as HTMLElement).click();
    await fixture.whenStable();
    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');
  });

  it('has no literal text in its template', () => {
    const text = readFileSync('src/app/shell/shell.html', 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\{\{[\s\S]*?\}\}/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/@[a-z]+\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
      .replace(/[{}]/g, '')
      .trim();
    expect(text).toBe('');
  });

  describe('navigation', () => {
    async function at(url: string) {
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          provideRouter([{ path: '**', children: [] }]),
          provideIcons(),
          { provide: AuthService, useValue: fakeAuth(ME) },
        ],
      });
      await TestBed.inject(Router).navigateByUrl(url);
      const fixture = TestBed.createComponent(Shell);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const link = (name: string) => el.querySelector(`[data-test="nav-${name}"]`);
      return { photos: link('photos'), albums: link('albums'), documents: link('documents') };
    }

    it('links Photos and Albums', async () => {
      const { photos, albums } = await at('/');
      expect(photos?.getAttribute('href')).toBe('/');
      expect(albums?.getAttribute('href')).toBe('/albums');
      expect(photos?.getAttribute('aria-current')).toBe('page');
      expect(albums?.getAttribute('aria-current')).toBeNull();
    });

    it('marks Albums on an album and its viewer, Photos on the viewer over the timeline', async () => {
      const inAlbum = await at('/albums/x/photos/y');
      expect(inAlbum.albums?.getAttribute('aria-current')).toBe('page');
      expect(inAlbum.photos?.getAttribute('aria-current')).toBeNull();
      TestBed.resetTestingModule();
      const viewer = await at('/photos/y');
      expect(viewer.photos?.getAttribute('aria-current')).toBe('page');
      TestBed.resetTestingModule();
      const settings = await at('/settings/profile');
      expect(settings.photos?.getAttribute('aria-current')).toBeNull();
      expect(settings.albums?.getAttribute('aria-current')).toBeNull();
    });

    it('links Documents and marks it on a document and on People', async () => {
      const list = await at('/documents');
      expect(list.documents?.getAttribute('href')).toBe('/documents');
      expect(list.documents?.getAttribute('aria-current')).toBe('page');
      expect(list.photos?.getAttribute('aria-current')).toBeNull();
      expect(navSection('/documents/x')).toBe('documents');
      expect(navSection('/people')).toBe('documents');
      expect(navSection('/documentsx')).toBeNull();
    });

    it('tile pages use the whole window, text and forms keep a column', async () => {
      for (const url of [
        '/',
        '/?from=mail',
        '/photos/x',
        '/albums',
        '/albums/a',
        '/albums/a/photos/x',
        '/trash',
      ]) {
        expect(isWide(url), url).toBe(true);
      }
      for (const url of [
        '/documents',
        '/documents/x',
        '/people',
        '/tags',
        '/settings/profile',
        '/upload',
        '/albumsx',
        '/trashed',
      ]) {
        expect(isWide(url), url).toBe(false);
      }
    });
  });
});
