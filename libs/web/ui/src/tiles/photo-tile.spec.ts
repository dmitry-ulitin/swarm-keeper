import { readFileSync } from 'node:fs';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TRANSLOCO_LOADER,
  type Translation,
  type TranslocoLoader,
  TranslocoService,
  provideTransloco,
} from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';
import { provideIcons } from '../icons';
import { PhotoTile, type TileView } from './photo-tile';
import { PICTURE_SOURCE, type PictureSource } from './picture-url';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
};
class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return Promise.resolve(files[path] ?? {});
  }
}

const tile = (id: string, sortAt: string, change: Partial<TileView> = {}): TileView => ({
  id,
  kind: 'photo',
  status: 'ready',
  durationMs: null,
  takenAt: null,
  sortAt,
  originalName: `${id}.jpg`,
  pictureVersion: 0,
  ...change,
});

/** Template text left after removing markup, interpolations and control flow: must be empty. */
function literalText(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/@let [^;]*;/g, '')
    .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

function configure(lang: 'en' | 'ru', source?: PictureSource) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideIcons(),
      provideTransloco({ config: { availableLangs: ['en', 'ru'], defaultLang: lang } }),
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
      ...(source ? [{ provide: PICTURE_SOURCE, useValue: source }] : []),
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang(lang);
}

async function settle(fixture: { whenStable(): Promise<unknown> }) {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
}

async function render(
  item: TileView,
  lang: 'en' | 'ru' = 'en',
  select: {
    selectable?: boolean;
    selected?: boolean;
    selecting?: boolean;
    starrable?: boolean;
    locks?: boolean;
    lockable?: boolean;
  } = {},
  source?: PictureSource,
) {
  configure(lang, source);
  const fixture = TestBed.createComponent(PhotoTile);
  fixture.componentRef.setInput('item', item);
  fixture.componentRef.setInput('lang', lang);
  for (const [name, value] of Object.entries(select)) fixture.componentRef.setInput(name, value);
  await settle(fixture);
  return { el: fixture.nativeElement as HTMLElement, fixture };
}

@Component({
  imports: [PhotoTile],
  template: `<a href="#" (click)="opened.set(true)"
    ><sk-photo-tile
      [item]="item"
      [selectable]="true"
      [selecting]="selecting()"
      [starrable]="true"
      [lockable]="true"
      (toggled)="toggled.set(true)"
      (starred)="starred.set(starred() + 1)"
      (lockPressed)="locked.set(locked() + 1)"
  /></a>`,
})
class InLink {
  readonly item = tile('a', '2024-03-02T10:00:00.000', { visibility: 'family' });
  readonly opened = signal(false);
  readonly toggled = signal(false);
  readonly selecting = signal(true);
  readonly starred = signal(0);
  readonly locked = signal(0);
}

describe('PhotoTile', () => {
  it('takes its pictures from the source of the page', async () => {
    const source: PictureSource = {
      picture: (id, what, version, size) => `/elsewhere/${id}/${what}/${version}/${size}`,
      video: (id) => `/elsewhere/${id}/video`,
    };
    const { el } = await render(
      tile('a', '2024-03-02T10:00:00.000', { pictureVersion: 2 }),
      'en',
      {},
      source,
    );
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/elsewhere/a/thumb/2/256');
    expect(img.getAttribute('srcset')).toBe(
      '/elsewhere/a/thumb/2/256 1x, /elsewhere/a/thumb/2/512 2x',
    );
  });

  it('names a photo without a file name by its date', async () => {
    const nameless = (change: Partial<TileView> = {}): TileView => ({
      ...tile('a', '', change),
      originalName: undefined,
      sortAt: undefined,
    });
    const taken = { local: '2026-07-04T10:00:00.000', offset: null };
    const alt = async (item: TileView, lang: 'en' | 'ru' = 'en') =>
      (await render(item, lang)).el.querySelector('img')!.alt;
    expect(await alt(nameless({ takenAt: taken }))).toBe('Photo, July 4, 2026');
    expect(await alt(nameless())).toBe('Photo');
    expect(await alt(nameless({ kind: 'video', takenAt: taken }))).toBe('Video, July 4, 2026');
    expect(await alt(nameless({ takenAt: taken }), 'ru')).toBe('Фото, 4 июля 2026 г.');
    expect(await alt(nameless({ kind: 'video' }), 'ru')).toBe('Видео');
    // A tile that is not a picture has the same name.
    const { el } = await render(nameless({ status: 'failed' }));
    expect(el.querySelector('[data-test="photo-tile"]')?.getAttribute('aria-label')).toBe('Photo');
  });

  it('uses the stable thumb URL with a 256/512 srcset, lazy loading and an alt with name and date', async () => {
    const { el } = await render(
      tile('id1', '2024-03-02T10:00:00.000', {
        originalName: 'IMG_1.HEIC',
        takenAt: { local: '2024-03-02T10:00:00.000', offset: null },
        pictureVersion: 3,
      }),
    );
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/v1/assets/id1/thumb?size=256&v=3');
    expect(img.getAttribute('srcset')).toBe(
      '/api/v1/assets/id1/thumb?size=256&v=3 1x, /api/v1/assets/id1/thumb?size=512&v=3 2x',
    );
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('alt')).toBe('IMG_1.HEIC, Mar 2, 2024');
    expect(el.querySelector('[data-test="photo-tile"]')?.getAttribute('data-status')).toBe('ready');
  });

  it('a row taller than the small thumb takes the big one on every screen', async () => {
    const { el, fixture } = await render(tile('id1', '2024-03-02T10:00:00.000'));
    const img = el.querySelector('img')!;
    fixture.componentRef.setInput('rowHeight', 256);
    await fixture.whenStable();
    expect(img.getAttribute('src')).toBe('/api/v1/assets/id1/thumb?size=256');
    fixture.componentRef.setInput('rowHeight', 300);
    await fixture.whenStable();
    expect(img.getAttribute('src')).toBe('/api/v1/assets/id1/thumb?size=512');
    expect(img.getAttribute('srcset')).toBeNull();
  });

  it('shows Processing… while processing', async () => {
    const { el } = await render(tile('id1', '2024-03-02T10:00:00.000', { status: 'processing' }));
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('Processing…');
  });

  it('shows a duration badge on videos', async () => {
    const { el } = await render(
      tile('v', '2024-03-02T10:00:00.000', { kind: 'video', durationMs: 84_000 }),
    );
    expect(el.querySelector('[data-test="duration"]')?.textContent?.trim()).toBe('1:24');
    const { el: long } = await render(
      tile('v', '2024-03-02T10:00:00.000', { kind: 'video', durationMs: 3_725_000 }),
    );
    expect(long.querySelector('[data-test="duration"]')?.textContent?.trim()).toBe('1:02:05');
  });

  it('marks a private tile with a labelled lock, in en and ru', async () => {
    const { el } = await render(tile('p', '2024-03-02T10:00:00.000', { visibility: 'private' }));
    const lock = el.querySelector('[data-test="tile-private"]');
    expect(lock?.getAttribute('role')).toBe('img');
    expect(lock?.getAttribute('aria-label')).toBe('Private');
    const { el: ru } = await render(
      tile('p', '2024-03-02T10:00:00.000', { visibility: 'private' }),
      'ru',
    );
    expect(ru.querySelector('[data-test="tile-private"]')?.getAttribute('aria-label')).toBe(
      'Личное',
    );
  });

  it('a family tile, or one that does not say, has no lock', async () => {
    const { el } = await render(tile('f', '2024-03-02T10:00:00.000', { visibility: 'family' }));
    expect(el.querySelector('[data-test="tile-private"]')).toBeNull();
    const { el: unknown } = await render(tile('u', '2024-03-02T10:00:00.000'));
    expect(unknown.querySelector('[data-test="tile-private"]')).toBeNull();
  });

  it('without locks a private tile has none, and a star keeps its place', async () => {
    const item = tile('p', '2024-03-02T10:00:00.000', { visibility: 'private' });
    const { el } = await render(item, 'en', { locks: false });
    expect(el.querySelector('[data-test="tile-private"]')).toBeNull();
    expect(el.querySelector('.marks')).toBeNull();
    const { el: starred } = await render({ ...item, favorite: true }, 'en', { locks: false });
    expect(starred.querySelector('[data-test="tile-private"]')).toBeNull();
    expect(starred.querySelector('[data-test="tile-favorite"]')).not.toBeNull();
  });

  const at = '2024-03-02T10:00:00.000';
  const iconOf = (el: Element | null) =>
    el?.querySelector('mat-icon')?.getAttribute('data-mat-icon-name');

  it.each([
    ['en', 'Favorite'],
    ['ru', 'В избранном'],
  ] as const)('a favorite carries the star, last beside the lock (%s)', async (lang, name) => {
    const { el } = await render(tile('p', at, { visibility: 'private', favorite: true }), lang);
    const star = el.querySelector('[data-test="tile-favorite"]');
    expect(star?.getAttribute('role')).toBe('img');
    expect(star?.getAttribute('aria-label')).toBe(name);
    expect(iconOf(star)).toBe('star-fill');
    const marks = [...el.querySelector('.marks')!.children];
    expect(marks.map((mark) => mark.getAttribute('data-test'))).toEqual([
      'tile-private',
      'tile-favorite',
    ]);
    expect(el.querySelector('[data-test="tile-star"]')).toBeNull();
  });

  it('a starrable tile has a star button that says what it does', async () => {
    const { el, fixture } = await render(tile('p', at), 'en', { starrable: true });
    const star = () => el.querySelector<HTMLElement>('[data-test="tile-star"]')!;
    expect(star().tabIndex).toBe(-1);
    expect(star().getAttribute('aria-label')).toBe('Add to favorites');
    expect(iconOf(star())).toBe('star');
    fixture.componentRef.setInput('item', tile('p', at, { favorite: true }));
    await settle(fixture);
    expect(star().getAttribute('aria-label')).toBe('Remove from favorites');
    expect(iconOf(star())).toBe('star-fill');
    expect(el.querySelector('[data-test="tile-favorite"]')).toBeNull();
  });

  it('while selecting the star is only a mark, an empty one on what is no favorite', async () => {
    const select = { selectable: true, selecting: true, starrable: true };
    const { el } = await render(tile('p', at, { favorite: true }), 'en', select);
    expect(el.querySelector('[data-test="tile-star"]')).toBeNull();
    expect(el.querySelector('[data-test="tile-favorite"]')).not.toBeNull();
    expect(el.querySelector('[data-test="tile-no-favorite"]')).toBeNull();
    const { el: plain } = await render(tile('p', at), 'en', select);
    const empty = plain.querySelector('[data-test="tile-no-favorite"]');
    expect(iconOf(empty)).toBe('star');
    expect(empty?.tagName).toBe('SPAN');
    expect(empty?.getAttribute('aria-hidden')).toBe('true');
    expect(plain.querySelector('[data-test="tile-star"]')).toBeNull();
    // Where there are no stars at all (the trash), selecting brings none.
    const { el: trash } = await render(tile('p', at), 'en', { ...select, starrable: false });
    expect(trash.querySelector('.marks')).toBeNull();
  });

  it.each([
    ['en', 'Show to family', 'Make private'],
    ['ru', 'Показать семье', 'Сделать личным'],
  ] as const)(
    'a lockable tile has a lock button before the star (%s)',
    async (lang, show, hide) => {
      const { el, fixture } = await render(tile('p', at, { visibility: 'private' }), lang, {
        starrable: true,
        lockable: true,
      });
      const lock = () => el.querySelector<HTMLElement>('[data-test="tile-lock"]')!;
      expect(lock().tabIndex).toBe(-1);
      expect(lock().getAttribute('aria-label')).toBe(show);
      expect(lock().classList.contains('off')).toBe(false);
      expect(iconOf(lock())).toBe('lock-fill');
      expect(el.querySelector('[data-test="tile-private"]')).toBeNull();
      const marks = [...el.querySelector('.marks')!.children];
      expect(marks.map((mark) => mark.getAttribute('data-test'))).toEqual([
        'tile-lock',
        'tile-star',
      ]);
      fixture.componentRef.setInput('item', tile('p', at, { visibility: 'family' }));
      await settle(fixture);
      expect(lock().getAttribute('aria-label')).toBe(hide);
      expect(lock().classList.contains('off')).toBe(true);
      expect(iconOf(lock())).toBe('lock_open');
    },
  );

  it('the lock is only a mark while selecting, and no lock at all without locks', async () => {
    const item = tile('p', at, { visibility: 'private' });
    const { el } = await render(item, 'en', { selectable: true, selecting: true, lockable: true });
    expect(el.querySelector('[data-test="tile-lock"]')).toBeNull();
    expect(el.querySelector('[data-test="tile-private"]')).not.toBeNull();
    const { el: personal } = await render(item, 'en', { locks: false, lockable: true });
    expect(personal.querySelector('.marks')).toBeNull();
  });

  it('while selecting a shown photo carries an open lock, where its lock could be pressed', async () => {
    const select = { selectable: true, selecting: true, lockable: true };
    const shown = tile('p', at, { visibility: 'family' });
    const { el } = await render(shown, 'en', select);
    const open = el.querySelector('[data-test="tile-shown"]');
    expect(iconOf(open)).toBe('lock_open');
    expect(open?.tagName).toBe('SPAN');
    expect(open?.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('[data-test="tile-lock"]')).toBeNull();
    expect(el.querySelector('[data-test="tile-private"]')).toBeNull();
    for (const without of [{ lockable: false }, { locks: false }]) {
      const { el: none } = await render(shown, 'en', { ...select, ...without });
      expect(none.querySelector('.marks')).toBeNull();
    }
  });

  it('neither a favorite nor starrable: no star', async () => {
    const { el } = await render(tile('p', at, { favorite: false }));
    expect(el.querySelector('.marks')).toBeNull();
  });

  it.each([
    ['star', 'starred'],
    ['lock', 'locked'],
  ] as const)('pressing the %s neither selects nor opens', async (mark, pressed) => {
    configure('en');
    const fixture = TestBed.createComponent(InLink);
    fixture.componentInstance.selecting.set(false);
    await settle(fixture);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    fixture.nativeElement.querySelector(`[data-test="tile-${mark}"]`).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(fixture.componentInstance[pressed]()).toBe(1);
    expect(fixture.componentInstance.toggled()).toBe(false);
    expect(fixture.componentInstance.opened()).toBe(false);
  });

  it.each([
    ['star', 'starred'],
    ['lock', 'locked'],
  ] as const)('a finger on the %s opens the photo, also beside a mouse', async (mark, pressed) => {
    configure('en');
    const fixture = TestBed.createComponent(InLink);
    fixture.componentInstance.selecting.set(false);
    await settle(fixture);
    const tap = new PointerEvent('click', {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
    });
    fixture.nativeElement.querySelector(`[data-test="tile-${mark}"]`).dispatchEvent(tap);
    expect(fixture.componentInstance[pressed]()).toBe(0);
    expect(fixture.componentInstance.opened()).toBe(true);
  });

  it('shows the type icon when the thumb fails', async () => {
    const { el, fixture } = await render(tile('v', '2024-03-02T10:00:00.000', { kind: 'video' }));
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(el.querySelector('img')).toBeNull();
    expect(
      el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ?? el.innerHTML,
    ).toContain('movie');
    // Another picture gets its own chance.
    fixture.componentRef.setInput(
      'item',
      tile('v', '2024-03-02T10:00:00.000', { kind: 'video', pictureVersion: 1 }),
    );
    await fixture.whenStable();
    expect(el.querySelector('img')).not.toBeNull();
    const { el: failed } = await render(tile('f', '2024-03-02T10:00:00.000', { status: 'failed' }));
    expect(failed.querySelector('img')).toBeNull();
    expect(failed.querySelector('mat-icon')).not.toBeNull();
  });

  it('marks a document with a badge and shows the document icon without a thumb', async () => {
    const { el, fixture } = await render(
      tile('d', '2024-03-02T10:00:00.000', { kind: 'document', originalName: 'scan.pdf' }),
    );
    expect(el.querySelector('[data-test="tile-document"]')).not.toBeNull();
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(
      el.querySelector('.tile > mat-icon')?.getAttribute('data-mat-icon-name') ?? el.innerHTML,
    ).toContain('description');
    const { el: photo } = await render(tile('p', '2024-03-02T10:00:00.000'));
    expect(photo.querySelector('[data-test="tile-document"]')).toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText('../../libs/web/ui/src/tiles/photo-tile.html')).toBe('');
  });

  it('the ring is no tab stop, unless the page makes it one', async () => {
    const { el, fixture } = await render(tile('id1', '2024-03-02T10:00:00.000'), 'en', {
      selectable: true,
    });
    const ring = el.querySelector<HTMLElement>('[data-test="tile-check"]')!;
    expect(ring.tabIndex).toBe(-1);
    fixture.componentRef.setInput('checkTab', 0);
    await settle(fixture);
    expect(ring.tabIndex).toBe(0);
  });

  it('shows a check ring when selectable and selecting', async () => {
    const { el } = await render(tile('a', '2024-03-02T10:00:00.000'), 'en', {
      selectable: true,
      selecting: true,
    });
    const ring = el.querySelector('[data-test="tile-check"]');
    expect(ring?.getAttribute('aria-pressed')).toBe('false');
    expect(ring?.getAttribute('aria-label')).toBe('Select');
    expect(el.classList.contains('selecting')).toBe(true);
    const { el: plain } = await render(tile('a', '2024-03-02T10:00:00.000'));
    expect(plain.querySelector('[data-test="tile-check"]')).toBeNull();
  });

  it('clicking the ring emits toggle and does not bubble to the link', async () => {
    configure('en');
    const fixture = TestBed.createComponent(InLink);
    await settle(fixture);
    (fixture.nativeElement.querySelector('[data-test="tile-check"]') as HTMLElement).click();
    expect(fixture.componentInstance.toggled()).toBe(true);
    expect(fixture.componentInstance.opened()).toBe(false);
  });

  it('a selected tile is aria-selected', async () => {
    const { el } = await render(tile('a', '2024-03-02T10:00:00.000'), 'ru', {
      selectable: true,
      selected: true,
    });
    expect(el.getAttribute('aria-selected')).toBe('true');
    expect(el.classList.contains('selected')).toBe(true);
    expect(el.querySelector('[data-test="tile-check"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('[data-test="tile-check"]')?.getAttribute('aria-label')).toBe(
      'Выбрать',
    );
  });
});
