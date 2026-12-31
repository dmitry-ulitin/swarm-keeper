import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import type { AssetDetails } from '../data-access';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { InfoPanel } from '../ui';
import { UI, fileLoader, literalText } from './testing';

const PHOTO: AssetDetails = {
  id: 'a',
  kind: 'photo',
  originalName: 'IMG_4127.HEIC',
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  description: null,
  tags: [],
  canDescribe: true,
  edits: { turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
  takenAt: { local: '2023-07-15T14:32:00.000', offset: 180 },
  fileModifiedAt: null,
  uploadedAt: '2026-12-02T09:00:00.000Z',
  uploadedBy: { name: 'Марина' },
  mime: 'image/heic',
  size: 5900,
  width: 4032,
  height: 3024,
  durationMs: null,
  place: null,
  camera: { make: 'Apple', model: 'iPhone 15', lens: 'iPhone 15 back camera 6.86mm f/1.6' },
  video: null,
};

async function render(
  details: AssetDetails,
  lang: 'en' | 'ru' = 'en',
  look: { personal?: boolean; own?: boolean; place?: object; canPlace?: boolean } = {},
) {
  TestBed.resetTestingModule();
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
  const fixture = TestBed.createComponent(InfoPanel);
  fixture.componentRef.setInput('details', details);
  fixture.componentRef.setInput('lang', lang);
  for (const [name, value] of Object.entries(look)) fixture.componentRef.setInput(name, value);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const row = (name: string) =>
    el.querySelector(`[data-test="info-${name}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ??
    null;
  return { el, row, fixture };
}

describe('InfoPanel', () => {
  it('rows for known values only, in en', async () => {
    const { row } = await render(PHOTO);
    expect(row('taken')).toContain('Taken');
    expect(row('taken')).toContain('July 15, 2023');
    expect(row('taken')).toContain('2:32');
    expect(row('taken')).toContain('UTC+3');
    expect(row('camera')).toContain('Apple iPhone 15');
    expect(row('camera')).toContain('6.86mm f/1.6');
    expect(row('size')).toContain('4032 × 3024');
    expect(row('size')).toContain('5.9 kB');
    expect(row('file')).toContain('IMG_4127.HEIC');
    expect(row('uploader')).toContain('Марина');
  });

  it('says where, with a way to the map', async () => {
    expect((await render(PHOTO)).row('place')).toBeNull();
    const params = { near: '24.1.2', view: '14/46.0103/9.2837' };
    const place = { text: 'Варенна, Ломбардия, Италия', params, byHand: false };
    const { el, row } = await render(PHOTO, 'ru', { place });
    expect(row('place')).toBe('Место Варенна, Ломбардия, Италия Показать на карте');
    const link = el.querySelector<HTMLAnchorElement>('[data-test="info-on-map"]')!;
    const url = new URL(link.href);
    expect(url.pathname).toBe('/map');
    expect(Object.fromEntries(url.searchParams)).toEqual(params);
  });

  it('a place can be changed or set by whoever may; one given by hand says so', async () => {
    const place = { text: 'Varenna, Italy', params: {}, byHand: true };
    expect((await render(PHOTO, 'en', { place })).row('place')).toMatch(
      /^Place Varenna, Italy Given by hand ?Show on map$/,
    );
    const { el, row } = await render(PHOTO, 'en', { place, canPlace: true });
    expect(row('place')).toMatch(/^Place Varenna, Italy Given by hand ?Show on map ?Change$/);
    const button = el.querySelector<HTMLElement>('[data-test="info-set-place"]')!;
    expect(button.getAttribute('aria-label')).toBe('Change place');
    const none = await render(PHOTO, 'ru', { canPlace: true });
    expect(none.row('place')).toBe('Место Указать место');
    let pressed = 0;
    none.fixture.componentInstance.placing.subscribe(() => pressed++);
    none.el.querySelector<HTMLElement>('[data-test="info-set-place"]')!.click();
    expect(pressed).toBe(1);
  });

  it('rows in ru, with a former member and no camera or capture time', async () => {
    const { row } = await render(
      { ...PHOTO, takenAt: null, camera: null, uploadedBy: null, width: null, height: null },
      'ru',
    );
    expect(row('taken')).toBeNull();
    expect(row('camera')).toBeNull();
    expect(row('size')).toContain('5,9 кБ');
    expect(row('size')).not.toContain('×');
    expect(row('uploader')).toContain('Загрузил');
    expect(row('uploader')).toContain('Бывший участник');
  });

  it("does not repeat a make the model already names, and shows a video's length", async () => {
    const { row } = await render({
      ...PHOTO,
      kind: 'video',
      durationMs: 83_000,
      camera: { make: 'Canon', model: 'Canon EOS R5', lens: null },
      takenAt: { local: '2023-07-15T14:32:00.000', offset: null },
      video: { status: 'ready' },
    });
    expect(row('camera')).toBe('Camera Canon EOS R5');
    expect(row('size')).toContain('1:23');
    expect(row('taken')).not.toContain('UTC');
  });

  it('says who sees it, in en and ru', async () => {
    const { row } = await render({ ...PHOTO, visibility: 'private' });
    expect(row('visibility')).toBe('Visible to Only you');
    const { row: ru } = await render({ ...PHOTO, visibility: 'family' }, 'ru');
    expect(ru('visibility')).toBe('Кто видит Вся семья');
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/info-panel.html`)).toBe('');
  });

  it('in a personal archive: when it was uploaded, not by whom nor who sees it', async () => {
    const { row } = await render(PHOTO, 'en', { personal: true, own: true });
    expect(row('visibility')).toBeNull();
    expect(row('uploader')).toMatch(/^Uploaded ?December 2, 2026/);
    expect(row('uploader')).not.toContain('Марина');
    const ru = await render(PHOTO, 'ru', { personal: true, own: true });
    expect(ru.row('uploader')).toMatch(/^Загружено ?2 декабря 2026/);
  });

  it('in a personal archive somebody else’s photo still says whose it is', async () => {
    const { row } = await render(PHOTO, 'en', { personal: true });
    expect(row('visibility')).toBeNull();
    expect(row('uploader')).toContain('Uploaded by Марина');
    const gone = await render({ ...PHOTO, uploadedBy: null }, 'en', { personal: true });
    expect(gone.row('uploader')).toContain('Former member');
  });
});
