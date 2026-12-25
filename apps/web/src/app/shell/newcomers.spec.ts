import { readFileSync } from 'node:fs';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialog } from '@angular/material/dialog';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceNewcomers } from './newcomers';

const json = (path: string) =>
  JSON.parse(readFileSync(`src/i18n/${path}.json`, 'utf8')) as Translation;

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return Promise.resolve(json(path));
  }
}

@Component({ template: '', changeDetection: ChangeDetectionStrategy.OnPush })
class Host {
  constructor() {
    announceNewcomers({ url, switching });
  }
}

@Component({ template: 'other', changeDetection: ChangeDetectionStrategy.OnPush })
class Other {}

const url = signal('/');
const switching = signal(false);

async function render(
  o: { names?: string[]; url?: string; lang?: 'en' | 'ru'; other?: boolean } = {},
) {
  url.set(o.url ?? '/');
  switching.set(false);
  const family = signal('f1');
  const newcomers = signal(o.names ?? ['Анна']);
  const auth = {
    activeFamily: () => ({ id: family() }),
    newcomers,
    refresh: vi.fn(async () => undefined),
    newcomersSeen: vi.fn(async () => newcomers.set([])),
  };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
      { provide: AuthService, useValue: auth },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const other = o.other ? TestBed.inject(MatDialog).open(Other) : null;
  const fixture = TestBed.createComponent(Host);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    }
    await fixture.whenStable();
  };
  await settle();
  const dialog = () => document.querySelector<HTMLElement>('[data-test="newcomers"]');
  const text = () => dialog()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const ok = async () => {
    document.querySelector<HTMLElement>('[data-test="newcomers-ok"]')!.click();
    await settle();
  };
  return { auth, family, newcomers, other, settle, dialog, text, ok };
}

describe('announceNewcomers', () => {
  afterEach(() => TestBed.inject(MatDialog).closeAll());

  it('names one, or several with "and"', async () => {
    expect((await render()).text()).toContain('Анна is now in your archive');
    TestBed.resetTestingModule();
    const several = await render({ names: ['Анна', 'Пётр', 'Мария'] });
    expect(several.text()).toContain('Анна, Пётр, and Мария are now in your archive');
    TestBed.resetTestingModule();
    const ru = await render({ names: ['Анна', 'Пётр'], lang: 'ru' });
    expect(ru.text()).toContain('Анна и Пётр теперь в вашем архиве');
  });

  it('says what a lock means, and names the button as the selection bar does', async () => {
    for (const lang of ['en', 'ru'] as const) {
      TestBed.resetTestingModule();
      const { dialog, text } = await render({ lang });
      expect(dialog()!.querySelector('mat-icon')?.getAttribute('data-mat-icon-name')).toBe('lock');
      const button = (json(`gallery/${lang}`)['selection'] as { share: string }).share;
      expect(text()).toContain(lang === 'en' ? `“${button}”` : `«${button}»`);
    }
  });

  it('has nothing to say without newcomers', async () => {
    expect((await render({ names: [] })).dialog()).toBeNull();
  });

  it('OK tells the server and it does not open again', async () => {
    const { auth, dialog, ok, settle } = await render();
    await ok();
    expect(auth.newcomersSeen).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    url.set('/albums');
    await settle();
    expect(dialog()).toBeNull();
  });

  it('Escape and a click outside do not close it', async () => {
    const { auth, dialog, settle } = await render();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.querySelector<HTMLElement>('.cdk-overlay-backdrop')!.click();
    await settle();
    expect(dialog()).not.toBeNull();
    expect(auth.newcomersSeen).not.toHaveBeenCalled();
  });

  it('waits for another dialog to close', async () => {
    const { other, dialog, settle } = await render({ other: true });
    expect(dialog()).toBeNull();
    other!.close();
    await settle();
    expect(dialog()).not.toBeNull();
  });

  it.each(['/photos/x', '/photos/x?show=mine', '/albums/a/photos/x'])(
    'waits while a photo is open (%s)',
    async (photo) => {
      const { dialog, settle } = await render({ url: photo });
      expect(dialog()).toBeNull();
      url.set('/albums/a');
      await settle();
      expect(dialog()).not.toBeNull();
    },
  );

  it('if OK could not be sent, it does not open again on this page', async () => {
    const { auth, dialog, ok, settle } = await render();
    auth.newcomersSeen.mockImplementation(() => Promise.reject(new Error('offline')));
    await ok();
    url.set('/albums');
    await settle();
    expect(auth.newcomersSeen).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('closes without telling the server when the active family changes', async () => {
    const { auth, family, newcomers, dialog, text, settle } = await render();
    switching.set(true);
    await settle();
    expect(dialog()).toBeNull();
    family.set('f2');
    newcomers.set([]);
    switching.set(false);
    await settle();
    expect(dialog()).toBeNull();
    family.set('f3');
    newcomers.set(['Ольга']);
    await settle();
    expect(text()).toContain('Ольга is now in your archive');
    expect(auth.newcomersSeen).not.toHaveBeenCalled();
  });

  it('OK does not tell the server about a family another tab has just opened', async () => {
    const { auth, family, newcomers, ok, text } = await render();
    auth.refresh.mockImplementation(async () => {
      family.set('f2');
      newcomers.set(['Ольга']);
      return undefined;
    });
    await ok();
    expect(auth.newcomersSeen).not.toHaveBeenCalled();
    expect(text()).toContain('Ольга is now in your archive');
  });

  it('the newcomers left while it waited', async () => {
    const { newcomers, dialog, settle } = await render({ url: '/photos/x' });
    newcomers.set([]);
    url.set('/');
    await settle();
    expect(dialog()).toBeNull();
  });

  it('goes when it was read on another device', async () => {
    const { auth, newcomers, dialog, settle } = await render();
    newcomers.set([]);
    await settle();
    expect(dialog()).toBeNull();
    expect(auth.newcomersSeen).not.toHaveBeenCalled();
  });
});
