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
  ...change,
});

/** Template text left after removing markup, interpolations and control flow: must be empty. */
function literalText(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

function configure(lang: 'en' | 'ru') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideIcons(),
      provideTransloco({ config: { availableLangs: ['en', 'ru'], defaultLang: lang } }),
      { provide: TRANSLOCO_LOADER, useClass: FileLoader },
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
  select: { selectable?: boolean; selected?: boolean; selecting?: boolean } = {},
) {
  configure(lang);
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
      [selecting]="true"
      (toggled)="toggled.set(true)"
  /></a>`,
})
class InLink {
  readonly item = tile('a', '2024-03-02T10:00:00.000');
  readonly opened = signal(false);
  readonly toggled = signal(false);
}

describe('PhotoTile', () => {
  it('uses the stable thumb URL with a 256/512 srcset, lazy loading and an alt with name and date', async () => {
    const { el } = await render(
      tile('id1', '2024-03-02T10:00:00.000', {
        originalName: 'IMG_1.HEIC',
        takenAt: { local: '2024-03-02T10:00:00.000', offset: null },
      }),
    );
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/v1/assets/id1/thumb?size=256');
    expect(img.getAttribute('srcset')).toBe(
      '/api/v1/assets/id1/thumb?size=256 1x, /api/v1/assets/id1/thumb?size=512 2x',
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

  it('shows the type icon when the thumb fails', async () => {
    const { el, fixture } = await render(tile('v', '2024-03-02T10:00:00.000', { kind: 'video' }));
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(el.querySelector('img')).toBeNull();
    expect(
      el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ?? el.innerHTML,
    ).toContain('movie');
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
