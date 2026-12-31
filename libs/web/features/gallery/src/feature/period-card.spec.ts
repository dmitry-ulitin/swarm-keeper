import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { PeriodCard, type PeriodCover, monthOnly } from '../ui';
import { UI, fileLoader, literalText } from './testing';

@Component({
  imports: [PeriodCard],
  template: `<sk-period-card
    [name]="name()"
    [year]="year()"
    [photos]="photos()"
    [videos]="videos()"
    [cover]="cover()"
    path="/"
    at="2021-08"
  />`,
})
class Host {
  readonly name = signal('August');
  readonly year = signal<string | null>('2021');
  readonly photos = signal(160);
  readonly videos = signal(0);
  readonly cover = signal<PeriodCover | null>({ assetId: 'a1', pictureVersion: 3 });
}

async function render(lang: 'en' | 'ru' = 'en') {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const text = () => el.querySelector('a')!.textContent!.replace(/\s+/g, ' ').trim();
  return { fixture, host: fixture.componentInstance, el, text };
}

describe('PeriodCard', () => {
  it('is a link named by its month, year and counts; the cover is decorative', async () => {
    const { el, text } = await render();
    expect(text()).toBe('August 2021 160 photos');
    expect(el.querySelector('a')!.getAttribute('href')).toBe('/?at=2021-08');
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/v1/assets/a1/thumb?size=512&v=3');
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('loading')).toBe('lazy');
  });

  it('counts photos and videos as the month headings do', async () => {
    const { host, fixture, el, text } = await render('ru');
    host.name.set('2021');
    host.year.set(null);
    host.photos.set(2);
    host.videos.set(3);
    await fixture.whenStable();
    expect(text()).toBe('2021 2 фото 3 видео');
    // The comma between them comes from the styles, right after the first.
    const loose = Array.from(el.querySelector('.counts')!.childNodes).filter(
      (node) => node instanceof Text && node.data !== '',
    );
    expect(loose).toEqual([]);
    host.photos.set(0);
    await fixture.whenStable();
    expect(text()).toBe('2021 3 видео');
  });

  it('shows an icon without a cover, and when the picture does not load', async () => {
    const { host, fixture, el } = await render();
    const shows = () => [!!el.querySelector('img'), !!el.querySelector('mat-icon')];
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(shows()).toEqual([false, true]);
    // Another cover gets its own chance.
    host.cover.set({ assetId: 'a2', pictureVersion: 0 });
    await fixture.whenStable();
    expect(shows()).toEqual([true, false]);
    host.cover.set(null);
    await fixture.whenStable();
    expect(shows()).toEqual([false, true]);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/period-card.html`)).toBe('');
  });
});

describe('monthOnly', () => {
  it('names a month without its year, capitalised', () => {
    expect(monthOnly('2021-08', 'en')).toBe('August');
    expect(monthOnly('2021-08', 'ru')).toBe('Август');
  });
});
