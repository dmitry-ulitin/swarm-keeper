import { readFileSync } from 'node:fs';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { MatSnackBar } from '@angular/material/snack-bar';
import { UNSENT_UPLOADS } from '@swarm-keeper/feature-upload';
import {
  AuthError,
  AuthService,
  type MayLeave,
  type MeResponse,
  UnsavedChanges,
  keepUnsaved,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { Shell, isWide, navSection } from './shell';

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return Promise.resolve(
      JSON.parse(readFileSync(`src/i18n/${path}.json`, 'utf8')) as Translation,
    );
  }
}

const ME: MeResponse = {
  user: {
    id: 'u1',
    name: 'Дмитрий',
    email: 'owner@example.test',
    locale: 'ru',
    uiSize: 'compact',
    twoFactorEnabled: true,
    hasPassword: true,
  },
  families: [{ id: 'f1', name: 'Ивановы', role: 'owner', memberCount: 4 }],
  activeFamilyId: 'f1',
  role: 'owner',
  permissions: ['member:create'],
  twoFactorRequired: false,
  newcomers: [],
  personId: null,
};

/** As long as a request takes: the page has time to render in between. */
const answer = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

function fakeAuth(me: MeResponse) {
  const state = signal<MeResponse | null>(me);
  return {
    user: () => state()?.user ?? null,
    permissions: () => state()?.permissions ?? [],
    families: () => state()?.families ?? [],
    personal: () =>
      state()?.families.find((f) => f.id === state()?.activeFamilyId)?.memberCount === 1,
    newcomers: () => state()?.newcomers ?? [],
    newcomersSeen: vi.fn(async () => undefined),
    refresh: vi.fn(answer),
    refreshIfOlder: vi.fn<(ms: number) => Promise<void>>(async () => undefined),
    switchFamily: vi.fn(async (id: string) => {
      await answer();
      state.update((now) => now && { ...now, activeFamilyId: id });
    }),
    activeFamily: () => state()?.families.find((f) => f.id === state()?.activeFamilyId) ?? null,
    signOut: vi.fn(async () => state.set(null)),
    /** What the next /me says, whoever asked for it. */
    answers: (me: MeResponse | null) => state.set(me),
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

  it('tells the one who was alone who has joined', async () => {
    const { fixture } = await render({ ...ME, newcomers: ['Анна'] });
    await fixture.whenStable();
    expect(document.querySelector('[data-test="newcomers"]')).not.toBeNull();
  });

  describe('a personal archive', () => {
    const ALONE: MeResponse = {
      ...ME,
      families: [{ ...ME.families[0]!, memberCount: 1 }],
      permissions: ['invitation:create'],
    };

    it('has no family in the header, and offers to invite relatives in the menu', async () => {
      const { fixture, menu } = await render(ALONE);
      expect(fixture.nativeElement.querySelector('[data-test="family"]')).toBeNull();
      const invite = menu()?.querySelector('[data-test="menu-invite"]');
      expect(invite?.getAttribute('href')).toBe('/settings/family');
    });

    it('does not offer it with others in the family, nor to who may not invite', async () => {
      const together = await render({ ...ALONE, families: ME.families });
      expect(together.menu()?.querySelector('[data-test="menu-invite"]')).toBeNull();
      TestBed.resetTestingModule();
      const member = await render({ ...ALONE, permissions: [] });
      expect(member.menu()?.querySelector('[data-test="menu-invite"]')).toBeNull();
    });

    it('keeps the switcher when it is one of several families', async () => {
      const { fixture } = await render({
        ...ALONE,
        families: [
          ...ALONE.families,
          { id: 'f2', name: 'Петровы', role: 'viewer', memberCount: 3 },
        ],
      });
      const family = fixture.nativeElement.querySelector('[data-test="family"]');
      expect(family?.textContent).toContain('Ивановы');
    });

    it('is looked up again when the tab comes back, not when it goes', async () => {
      const { auth, fixture } = await render(ALONE);
      const state = vi.spyOn(document, 'visibilityState', 'get');
      state.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(auth.refreshIfOlder).not.toHaveBeenCalled();
      state.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(auth.refreshIfOlder).toHaveBeenCalledWith(60_000);
      fixture.destroy();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(auth.refreshIfOlder).toHaveBeenCalledTimes(1);
      state.mockRestore();
    });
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

  describe('family switcher', () => {
    const TWO: MeResponse = {
      ...ME,
      families: [...ME.families, { id: 'f2', name: 'Петровы', role: 'viewer', memberCount: 21 }],
    };
    let opened: string[] = [];

    /** Notes the family each time it is created, as a page loading its data would. */
    @Component({
      template: `<p data-test="page">{{ url }}</p>`,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class Page {
      private readonly auth = inject(AuthService);
      protected readonly url = inject(ActivatedRoute).snapshot.url.join('/');
      constructor() {
        opened.push(`${this.url}@${this.auth.activeFamily()?.id}`);
      }
    }

    /** What a form with unsaved changes was asked, and what its reader answers. */
    const mayLeave = vi.fn<() => Promise<boolean>>();
    @Component({ template: `form`, changeDetection: ChangeDetectionStrategy.OnPush })
    class FormPage extends Page implements MayLeave {
      readonly mayLeave = mayLeave;
      constructor() {
        super();
        inject(UnsavedChanges).hold(this);
      }
    }

    async function show(me: MeResponse, url = '/', unsent = 0) {
      opened = [];
      const auth = fakeAuth(me);
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          provideRouter([
            { path: 'form', component: FormPage, canDeactivate: [keepUnsaved] },
            { path: '**', component: Page },
          ]),
          { provide: TRANSLOCO_LOADER, useClass: FileLoader },
          { provide: UNSENT_UPLOADS, useValue: signal(unsent) },
          provideIcons(),
          { provide: AuthService, useValue: auth },
        ],
      });
      const router = TestBed.inject(Router);
      const fixture = TestBed.createComponent(Shell);
      await router.navigateByUrl(url);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const button = () => el.querySelector<HTMLElement>('[data-test="family"]');
      const items = () => [
        ...document.querySelectorAll<HTMLElement>('[data-test="family-option"]'),
      ];
      const open = async () => {
        button()?.click();
        await fixture.whenStable();
      };
      return { auth, router, fixture, el, button, items, open };
    }

    it('with one family is a link to the family page', async () => {
      const { button } = await show(ME);
      expect(button()?.textContent).toContain('Ивановы');
      expect(button()?.getAttribute('href')).toBe('/settings/family');
      expect(button()?.querySelector('mat-icon')).toBeNull();
    });

    it('stands next to the user menu, the app name staying at the left', async () => {
      const { el } = await show(ME);
      const bar = el.querySelector('header')!;
      expect(bar.firstElementChild?.textContent).toContain('Swarm Keeper');
      expect(bar.lastElementChild?.getAttribute('data-test')).toBe('user-menu');
      expect(bar.lastElementChild?.previousElementSibling?.localName).toBe('sk-family-switcher');
    });

    it('is absent without a family', async () => {
      const { button } = await show({ ...ME, families: [], activeFamilyId: null, role: null });
      expect(button()).toBeNull();
    });

    it('lists the families with role and member count, the active one checked', async () => {
      const { items, open } = await show(TWO);
      await open();
      expect(items().map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false']);
      expect(items()[0]?.textContent).toContain('Owner · 4 members');
      expect(items()[1]?.textContent).toContain('Петровы');
      expect(items()[1]?.textContent).toContain('Viewer · 21 members');
    });

    it('links to the members for whoever may invite only', async () => {
      const link = () => document.querySelector('[data-test="family-members"]');
      const owner = await show({ ...TWO, permissions: ['invitation:create'] });
      await owner.open();
      expect(link()?.getAttribute('href')).toBe('/settings/family');
      TestBed.resetTestingModule();
      const viewer = await show({ ...TWO, permissions: ['asset:read'] });
      await viewer.open();
      expect(viewer.items()).toHaveLength(2);
      expect(link()).toBeNull();
    });

    it('switches and opens the photos anew, never the old page in the new family', async () => {
      const { auth, router, items, open, fixture, button } = await show(TWO, '/albums/x');
      await open();
      items()[1]?.click();
      await vi.waitFor(() => expect(opened).toHaveLength(2));
      await fixture.whenStable();
      expect(auth.switchFamily).toHaveBeenCalledWith('f2');
      expect(router.url).toBe('/');
      expect(opened).toEqual(['albums/x@f1', '@f2']);
      expect(button()?.textContent).toContain('Петровы');
    });

    it('reopens the photos when they are already shown', async () => {
      const { items, open } = await show(TWO);
      await open();
      items()[1]?.click();
      await vi.waitFor(() => expect(opened).toEqual(['@f1', '@f2']));
    });

    it('the active family is not switched to again', async () => {
      const { auth, items, open, fixture } = await show(TWO);
      await open();
      items()[0]?.click();
      await fixture.whenStable();
      expect(auth.switchFamily).not.toHaveBeenCalled();
    });

    it('a failed switch says so and stays on the page', async () => {
      const { auth, router, items, open } = await show(TWO, '/albums/x');
      const snack = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
      auth.switchFamily.mockImplementationOnce(async () => {
        await answer();
        throw new AuthError('UNKNOWN');
      });
      await open();
      items()[1]?.click();
      await vi.waitFor(() => expect(snack).toHaveBeenCalled());
      expect(snack.mock.calls[0]?.[0]).toBe("Couldn't switch the family. Try again.");
      expect(router.url).toBe('/albums/x');
      await vi.waitFor(() => expect(opened).toEqual(['albums/x@f1', 'albums/x@f1']));
    });

    describe('while files are uploading', () => {
      async function pick() {
        const shown = await show(TWO, '/', 2);
        await shown.open();
        shown.items()[1]?.click();
        const ask = await vi.waitFor(() => {
          const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
          expect(dialog).not.toBeNull();
          return dialog!;
        });
        await shown.fixture.whenStable();
        return { ...shown, ask };
      }

      it('asks first, and leaves everything as it was on Stay', async () => {
        const { ask, auth, button, fixture } = await pick();
        expect(ask.textContent).toContain('2 files');
        expect(ask.textContent).toContain('Петровы');
        ask.querySelector<HTMLElement>('[data-test="switch-stay"]')?.click();
        await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
        await fixture.whenStable();
        expect(auth.switchFamily).not.toHaveBeenCalled();
        expect(button()?.textContent).toContain('Ивановы');
      });

      it('switches once confirmed', async () => {
        const { ask, auth, button } = await pick();
        ask.querySelector<HTMLElement>('[data-test="switch-confirm"]')?.click();
        await vi.waitFor(() => expect(auth.switchFamily).toHaveBeenCalledWith('f2'));
        await vi.waitFor(() => expect(button()?.textContent).toContain('Петровы'));
      });
    });

    describe('while a form has unsaved changes', () => {
      async function onForm(answers: boolean) {
        mayLeave.mockReset().mockResolvedValue(answers);
        const snack = vi.spyOn(MatSnackBar.prototype, 'open');
        return { ...(await show(TWO, '/form')), snack };
      }
      const signOut = async (r: Awaited<ReturnType<typeof onForm>>) => {
        r.el.querySelector<HTMLElement>('[data-test="user-menu"]')?.click();
        await r.fixture.whenStable();
        document.querySelector<HTMLElement>('[data-test="sign-out"]')?.click();
        await r.fixture.whenStable();
        await answer();
      };

      it('asks before a switch, and leaves everything as it was on Stay', async () => {
        const { open, items, auth, router } = await onForm(false);
        await open();
        items()[1]?.click();
        await vi.waitFor(() => expect(mayLeave).toHaveBeenCalledTimes(1));
        await answer();
        expect(auth.switchFamily).not.toHaveBeenCalled();
        expect(router.url).toBe('/form');
        expect(opened).toEqual(['form@f1']);
      });

      it('asks once, then switches and opens the photos', async () => {
        const { open, items, router, snack } = await onForm(true);
        await open();
        items()[1]?.click();
        await vi.waitFor(() => expect(opened).toEqual(['form@f1', '@f2']));
        expect(router.url).toBe('/');
        expect(mayLeave).toHaveBeenCalledTimes(1);
        expect(snack).not.toHaveBeenCalled();
      });

      it('asks before signing out, and stays signed in on Stay', async () => {
        const r = await onForm(false);
        await signOut(r);
        expect(mayLeave).toHaveBeenCalledTimes(1);
        expect(r.auth.signOut).not.toHaveBeenCalled();
        expect(r.router.url).toBe('/form');
      });

      it('signs out once agreed, asking once', async () => {
        const r = await onForm(true);
        await signOut(r);
        await vi.waitFor(() => expect(r.router.url).toBe('/login'));
        expect(mayLeave).toHaveBeenCalledTimes(1);
      });

      it('does not ask when the family or the session is gone already', async () => {
        const other = await onForm(false);
        other.auth.answers({ ...TWO, activeFamilyId: 'f2' });
        await vi.waitFor(() => expect(opened).toEqual(['form@f1', '@f2']));
        expect(other.router.url).toBe('/');
        TestBed.resetTestingModule();
        const ended = await onForm(false);
        ended.auth.answers(null);
        await vi.waitFor(() => expect(ended.router.url).toBe('/login?returnUrl=%2Fform'));
        expect(mayLeave).not.toHaveBeenCalled();
      });
    });

    it('a /me that finds another family active opens the photos anew', async () => {
      const { auth, router, fixture, button } = await show(TWO, '/albums/x');
      auth.answers({ ...TWO, activeFamilyId: 'f2' });
      await vi.waitFor(() => expect(opened).toEqual(['albums/x@f1', '@f2']));
      await fixture.whenStable();
      expect(router.url).toBe('/');
      expect(button()?.textContent).toContain('Петровы');
    });

    it('a /me that finds nobody signed in asks to sign in and remembers the page', async () => {
      const { auth, router } = await show(TWO, '/albums/x');
      auth.answers(null);
      await vi.waitFor(() => expect(router.url).toBe('/login?returnUrl=%2Falbums%2Fx'));
    });

    it('a /me with the same family leaves the page alone', async () => {
      const { auth, router, fixture } = await show(TWO, '/albums/x');
      auth.answers({
        ...TWO,
        families: TWO.families.map((f) => ({ ...f, memberCount: f.memberCount + 1 })),
      });
      await fixture.whenStable();
      await answer();
      expect(opened).toEqual(['albums/x@f1']);
      expect(router.url).toBe('/albums/x');
    });

    it('signing out oneself does not remember the page', async () => {
      const { router, fixture, el } = await show(TWO, '/albums/x');
      el.querySelector<HTMLElement>('[data-test="user-menu"]')?.click();
      await fixture.whenStable();
      document.querySelector<HTMLElement>('[data-test="sign-out"]')?.click();
      await vi.waitFor(() => expect(router.url).toMatch(/^\/login/));
      await fixture.whenStable();
      await answer();
      expect(router.url).toBe('/login');
    });

    it('follows a switch made in another tab', async () => {
      const { auth, router } = await show(TWO, '/albums/x');
      const tab = new BroadcastChannel('sk-family');
      tab.postMessage('f2');
      await vi.waitFor(() => expect(auth.refresh).toHaveBeenCalled());
      await vi.waitFor(() => expect(router.url).toBe('/'));
      tab.close();
    });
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
      return {
        photos: link('photos'),
        albums: link('albums'),
        documents: link('documents'),
        people: link('people'),
      };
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

    it('links People and marks it on the list and on a card', async () => {
      const list = await at('/people/x');
      expect(list.people?.getAttribute('href')).toBe('/people');
      expect(list.people?.getAttribute('aria-current')).toBe('page');
      expect(list.documents?.getAttribute('aria-current')).toBeNull();
      expect(navSection('/people?q=x')).toBe('people');
      expect(navSection('/peoplex')).toBeNull();
    });

    it('links Documents and marks it on a document', async () => {
      const list = await at('/documents');
      expect(list.documents?.getAttribute('href')).toBe('/documents');
      expect(list.documents?.getAttribute('aria-current')).toBe('page');
      expect(list.photos?.getAttribute('aria-current')).toBeNull();
      expect(navSection('/documents/x')).toBe('documents');
      expect(navSection('/years?at=2021')).toBe('photos');
      expect(navSection('/months')).toBe('photos');
      expect(navSection('/map?view=3/46/9')).toBe('photos');
      expect(navSection('/map/photos/x')).toBe('photos');
      expect(navSection('/mapx')).toBeNull();
      expect(navSection('/documentsx')).toBeNull();
    });

    it('tile pages use the whole window, text and forms keep a column', async () => {
      for (const url of [
        '/',
        '/?from=mail',
        '/years',
        '/months?at=2021',
        '/map?view=3/46/9',
        '/map/photos/x',
        '/photos/x',
        '/albums',
        '/albums/a',
        '/albums/a/photos/x',
        '/trash',
        '/people/faces',
        '/people/faces?person=x',
      ]) {
        expect(isWide(url), url).toBe(true);
      }
      for (const url of [
        '/documents',
        '/documents/x',
        '/people',
        '/people/x',
        '/tags',
        '/settings/profile',
        '/upload',
        '/albumsx',
        '/monthsx',
        '/trashed',
      ]) {
        expect(isWide(url), url).toBe(false);
      }
    });
  });
});
