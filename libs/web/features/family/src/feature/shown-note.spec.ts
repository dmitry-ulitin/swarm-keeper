import { TestBed } from '@angular/core/testing';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { FamilyApi, type Shown } from '../data-access';
import { ShownNote } from './shown-note';
import { ALONE, FEATURE, NOTHING, fakeApi, fakeAuth, fileLoader, literalText } from './testing';

const SOME: Shown = { ...NOTHING, photos: 12, albums: 1, canHide: true };
const ALL: Shown = { ...NOTHING, photos: 2, documents: 5, albums: 21, canHide: true };

async function render(shown: () => Promise<Shown>, lang: 'en' | 'ru' = 'en') {
  TestBed.resetTestingModule();
  const api = fakeApi();
  api.shown.mockImplementation(shown);
  const auth = fakeAuth(ALONE);
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('family'),
      { provide: AuthService, useValue: auth },
      { provide: FamilyApi, useValue: api },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  TestBed.tick();
  // The Family tab that opens the dialog has loaded its texts by then.
  await firstValueFrom(TestBed.inject(TranslocoService).load(`family/${lang}`));
  const fixture = TestBed.createComponent(ShownNote);
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = (hook: string) => el.querySelector<HTMLButtonElement>(`[data-test="${hook}"]`);
  const text = () => el.textContent!.replace(/\s+/g, ' ').trim();
  const press = async (hook: string) => {
    q(hook)!.click();
    await settle();
  };
  return { api, auth, el, q, text, press, settle };
}

describe('ShownNote', () => {
  it('has nothing to say when nothing is shown, or not yet known', async () => {
    expect((await render(async () => NOTHING)).text()).toBe('');
    expect((await render(() => new Promise<never>(() => undefined))).text()).toBe('');
  });

  it('tells what the family sees, leaving out what there is none of', async () => {
    const { el, text, q } = await render(async () => SOME);
    expect(text()).toContain('already shown to the family: 12 photos and 1 album.');
    expect(q('shown-hide')?.textContent?.trim()).toBe('Make private');
    expect(el.getAttribute('role')).toBe('status');
    const ru = await render(async () => ALL, 'ru');
    expect(ru.text()).toContain('уже показано семье: 2 фото, 5 документов и 21 альбом.');
    expect(ru.q('shown-hide')?.textContent?.trim()).toBe('Сделать личными');
  });

  it('tells of the trash apart, where only owners and admins look', async () => {
    const { text, q, press } = await render(async () => ({ ...SOME, trash: 3 }));
    expect(text()).toContain('12 photos and 1 album.');
    expect(text()).toContain(
      'The trash holds 3 items the family has seen: a new owner or admin will see them there.',
    );
    await press('shown-hide');
    expect(text()).toBe('');
    // With nothing else shown, it is all there is to say.
    const only = await render(async () => ({ ...NOTHING, trash: 1, canHide: true }), 'ru');
    expect(only.text()).toBe(
      'В корзине лежит 1 объект, который семья уже видела: новый владелец или администратор увидит его там. Сделать личными',
    );
    expect(only.q('shown-hide')).not.toBeNull();
    expect(q('shown-hide')).toBeNull();
  });

  it('makes it private, and then tells what is left', async () => {
    const { api, q, text, press } = await render(async () => SOME);
    api.hideShown.mockImplementation(async () => ({ ...NOTHING, photos: 3 }));
    await press('shown-hide');
    expect(api.hideShown).toHaveBeenCalledTimes(1);
    expect(text()).toContain('already shown to the family: 3 photos.');
    expect(text()).toContain("Former members added this, so it can't be made private.");
    expect(q('shown-hide')).toBeNull();
  });

  it('goes when nothing is left', async () => {
    const { el, text, q, press } = await render(async () => SOME);
    document.body.append(el);
    q('shown-hide')!.focus();
    await press('shown-hide');
    expect(text()).toBe('');
    // The button is gone, but the keyboard's place in the dialog is not.
    expect(document.activeElement).toBe(el);
    el.remove();
  });

  it.each([
    ['en', 'Links for friends were closed: 2'],
    ['ru', 'Закрыто ссылок для друзей: 2'],
  ] as const)('tells that links for friends were closed with it, in %s', async (lang, line) => {
    const { api, q, text, press } = await render(async () => SOME, lang);
    expect(q('shown-links')).toBeNull();
    api.hideShown.mockImplementation(async () => ({ ...NOTHING, closedLinks: 2 }));
    await press('shown-hide');
    // Nothing is left that the family sees: this is all there is to say.
    expect(text()).toBe(line);
  });

  it('tells of closed links under what is left', async () => {
    const { api, text, press } = await render(async () => SOME);
    api.hideShown.mockImplementation(async () => ({ ...NOTHING, photos: 3, closedLinks: 1 }));
    await press('shown-hide');
    expect(text()).toContain('already shown to the family: 3 photos.');
    expect(text()).toMatch(
      /Former members added this, so it can't be made private\.\s*Links for friends were closed: 1$/,
    );
  });

  it('cannot be pressed twice', async () => {
    const { api, q, press, settle } = await render(async () => SOME);
    let done!: (left: Shown) => void;
    api.hideShown.mockImplementation(() => new Promise((resolve) => (done = resolve)));
    await press('shown-hide');
    expect(q('shown-hide')!.disabled).toBe(true);
    done(NOTHING);
    await settle();
    expect(q('shown-hide')).toBeNull();
  });

  it('when somebody has joined meanwhile, says nothing was changed and reads who is there', async () => {
    const { api, auth, q, press } = await render(async () => SOME);
    api.hideShown.mockImplementation(() => Promise.reject({ error: { code: 'NOT_ALONE' } }));
    await press('shown-hide');
    expect(q('shown-error')?.textContent).toContain('Somebody has just joined');
    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(q('shown-hide')).toBeNull();
  });

  it('any other failure can be tried again', async () => {
    const { api, auth, q, text, press } = await render(async () => SOME);
    api.hideShown.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    await press('shown-hide');
    expect(q('shown-error')?.textContent).toContain("Couldn't make them private. Try again.");
    expect(auth.refresh).not.toHaveBeenCalled();
    await press('shown-hide');
    expect(text()).toBe('');
  });

  it('says when it could not be checked, and checks again', async () => {
    const load = vi.fn<() => Promise<Shown>>().mockRejectedValueOnce(new Error('offline'));
    load.mockResolvedValue(SOME);
    const { q, text, press } = await render(load);
    expect(q('shown-load-error')?.textContent).toContain(
      "Couldn't check what the family already sees.",
    );
    await press('shown-retry');
    expect(q('shown-load-error')).toBeNull();
    expect(text()).toContain('12 photos and 1 album');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/shown-note.html`)).toBe('');
  });
});
