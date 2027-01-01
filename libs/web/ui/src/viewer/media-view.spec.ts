import { readFileSync } from 'node:fs';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TRANSLOCO_LOADER,
  type Translation,
  type TranslocoLoader,
  provideTransloco,
} from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';
import { provideIcons } from '../icons';
import { PICTURE_SOURCE, type PictureSource } from '../tiles/picture-url';
import { type MediaItem, MediaView } from './media-view';

// ng test runs from apps/web.
const english: Translation = JSON.parse(readFileSync('src/i18n/en.json', 'utf8'));
class FileLoader implements TranslocoLoader {
  getTranslation() {
    return Promise.resolve(english);
  }
}
const providers = [
  provideIcons(),
  provideTransloco({ config: { availableLangs: ['en'], defaultLang: 'en' } }),
  { provide: TRANSLOCO_LOADER, useClass: FileLoader },
];

const photo = (id: string, label = `${id}.jpg`): MediaItem => ({
  ...{ id, kind: 'photo', video: null, label, pictureVersion: 0 },
});
const original = (id: string) => `/api/v1/assets/${id}/original`;
const PLACE = { left: -400, top: -300, width: 1800, height: 1200 };

@Component({
  imports: [MediaView],
  template: `<sk-media-view
    [item]="item()"
    [place]="place()"
    [original]="original()"
    [stage]="{ width: 1000, height: 500 }"
    [angle]="angle()"
    (originalFailed)="failed($event)"
  />`,
})
class Host {
  readonly item = signal(photo('a'));
  readonly place = signal<typeof PLACE | null>(null);
  readonly original = signal<string | null>(null);
  readonly angle = signal(0);
  readonly failed = vi.fn();
}

describe('MediaView', () => {
  it('takes its pictures from the source of the page', async () => {
    const source: PictureSource = {
      picture: (id, what, version) => `/elsewhere/${id}/${what}/${version}`,
      video: (id) => `/elsewhere/${id}/video`,
    };
    TestBed.configureTestingModule({
      providers: [...providers, { provide: PICTURE_SOURCE, useValue: source }],
    });
    const fixture = TestBed.createComponent(MediaView);
    fixture.componentRef.setInput('item', { ...photo('a'), pictureVersion: 2 });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('img')!.getAttribute('src')).toBe('/elsewhere/a/preview/2');
    fixture.componentRef.setInput('item', {
      ...photo('b'),
      kind: 'video',
      video: { status: 'ready' },
    });
    await fixture.whenStable();
    const video = el.querySelector('video')!;
    expect(video.getAttribute('src')).toBe('/elsewhere/b/video');
    expect(video.getAttribute('poster')).toBe('/elsewhere/b/preview/0');
  });

  it('has no literal text in its template', () => {
    const left = readFileSync('../../libs/web/ui/src/viewer/media-view.html', 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\{\{[\s\S]*?\}\}/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/@let [^;]*;/g, '')
      .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
      .replace(/[{}]/g, '');
    expect(left.trim()).toBe('');
  });

  async function setup() {
    TestBed.configureTestingModule({ providers });
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      // The decoding is heard of first.
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };
    await settle();
    const image = (name: string) =>
      el.querySelector<HTMLImageElement>(`[data-test="viewer-${name}"]`);
    /** The original comes in; the promise of its decoding is the test's. */
    const come = (decoded: Promise<void>) => {
      const image = el.querySelector<HTMLImageElement>('[data-test="viewer-original"]')!;
      image.decode = () => decoded;
      image.dispatchEvent(new Event('load'));
    };
    /** Which of the two is seen. */
    const seen = () => ({
      photo: !image('photo')!.classList.contains('covered'),
      original: !!image('original') && !image('original')!.classList.contains('waiting'),
    });
    return { host, settle, image, come, seen };
  }

  it('a whole photo is one image, fitted by the browser', async () => {
    const v = await setup();
    expect(v.image('original')).toBeNull();
    expect(v.image('photo')!.getAttribute('style') ?? '').toBe('');
    expect(v.image('photo')!.draggable).toBe(false);
  });

  it('is turned on the screen, fitted as it will be', async () => {
    const v = await setup();
    const img = v.image('photo')!;
    Object.defineProperty(img, 'naturalWidth', { value: 1440 });
    Object.defineProperty(img, 'naturalHeight', { value: 720 });
    img.dispatchEvent(new Event('load'));
    v.host.angle.set(90);
    await v.settle();
    expect(img.style.transform).toBe('rotate(90deg) scale(0.5)');
    expect(img.classList).toContain('turning');
    v.host.angle.set(0);
    await v.settle();
    expect(img.style.transform).toBe('');
    // No way back is shown: the turned picture has just come instead.
    expect(img.classList).not.toContain('turning');
  });

  it('at a place, both images lie there', async () => {
    const v = await setup();
    v.host.place.set(PLACE);
    v.host.original.set(original('a'));
    await v.settle();
    for (const image of [v.image('photo')!, v.image('original')!]) {
      const { left, top, width, height } = image.style;
      expect([left, top, width, height]).toEqual(['-400px', '-300px', '1800px', '1200px']);
      expect(image.draggable).toBe(false);
    }
  });

  it('shows the version of the preview it is told, and gives each its own chance', async () => {
    const { host, image, settle } = await setup();
    image('photo')!.dispatchEvent(new Event('error'));
    await settle();
    expect(image('photo')).toBeNull();
    host.item.set({ ...photo('a'), pictureVersion: 3 });
    await settle();
    expect(image('photo')?.getAttribute('src')).toBe('/api/v1/assets/a/preview?v=3');
  });

  it('the original takes the place of the preview once decoded, and keeps it', async () => {
    const v = await setup();
    v.host.place.set(PLACE);
    v.host.original.set(original('a'));
    await v.settle();
    expect(v.image('original')!.getAttribute('src')).toBe(original('a'));
    let decoded!: () => void;
    v.come(new Promise<void>((resolve) => (decoded = resolve)));
    await v.settle();
    expect(v.seen()).toEqual({ photo: true, original: false });
    decoded();
    await v.settle();
    expect(v.seen()).toEqual({ photo: false, original: true });
    v.host.place.set(null);
    await v.settle();
    expect(v.seen()).toEqual({ photo: false, original: true });
  });

  it('only the preview has the name', async () => {
    const v = await setup();
    v.host.original.set(original('a'));
    await v.settle();
    expect(v.image('photo')!.alt).toBe('a.jpg');
    expect(v.image('original')!.alt).toBe('');
    expect(v.image('original')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('an original that does not load or cannot be decoded leaves the preview', async () => {
    const v = await setup();
    v.host.original.set(original('a'));
    await v.settle();
    v.image('original')!.dispatchEvent(new Event('error'));
    expect(v.host.failed).toHaveBeenCalledExactlyOnceWith(original('a'));
    v.come(Promise.reject(new Error('EncodingError')));
    await v.settle();
    expect(v.host.failed).toHaveBeenCalledTimes(2);
    expect(v.seen()).toEqual({ photo: true, original: false });
  });

  it('a late original of the photo before is not shown over the next one', async () => {
    const v = await setup();
    v.host.original.set(original('a'));
    await v.settle();
    let decoded!: () => void;
    v.come(new Promise<void>((resolve) => (decoded = resolve)));
    v.host.item.set(photo('b'));
    v.host.original.set(original('b'));
    await v.settle();
    decoded();
    await v.settle();
    expect(v.seen()).toEqual({ photo: true, original: false });
    expect(v.host.failed).not.toHaveBeenCalled();
  });

  it('a new label does not load anything again', async () => {
    const v = await setup();
    v.host.original.set(original('a'));
    await v.settle();
    v.come(Promise.resolve());
    await v.settle();
    const images = [v.image('photo'), v.image('original')];
    v.host.item.set(photo('a', 'other'));
    await v.settle();
    expect([v.image('photo'), v.image('original')]).toEqual(images);
    expect(v.seen()).toEqual({ photo: false, original: true });
  });
});
