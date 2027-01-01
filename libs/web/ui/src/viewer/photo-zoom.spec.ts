import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PICTURE_SOURCE } from '../tiles/picture-url';
import { PhotoZoom, type Zoomed } from './photo-zoom';

const original = (id: string) => `/api/v1/assets/${id}/file`;
const photo = (id: string, change: Partial<Zoomed> = {}): Zoomed => ({
  ...{ id, mime: 'image/jpeg', width: 3000, height: 2000, pictureVersion: 0 },
  ...change,
});

describe('PhotoZoom', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A photo of 3000 by 2000 on a stage of 1000 by 600, where it is 900 wide when whole. */
  function setup(shown = photo('a')) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [PhotoZoom] });
    const zoom = TestBed.inject(PhotoZoom);
    const show = (next: Zoomed) => {
      zoom.photo.set(next);
      zoom.picture.set({ width: 1440, height: 960 });
    };
    show(shown);
    zoom.stage.set({ width: 1000, height: 600 });
    const width = () => Math.round(zoom.place()?.width ?? 0);
    return { zoom, show, width };
  }

  it('begins whole, and does nothing before there is a photo', () => {
    const { zoom } = setup();
    expect(zoom.zoomable()).toBe(true);
    expect(zoom.whole()).toBe(true);
    expect(zoom.place()).toBeNull();
    zoom.photo.set(null);
    zoom.scaleBy(2);
    zoom.toggle({ x: 0, y: 0 });
    zoom.move({ x: 9, y: 9 });
    expect(zoom.zoomable()).toBe(false);
    expect(zoom.place()).toBeNull();
    expect(zoom.original()).toBeNull();
  });

  it('asks for the original with the first zoom, and keeps it when whole again', () => {
    const { zoom, show } = setup();
    expect(zoom.original()).toBeNull();
    zoom.scaleBy(1 / 1.5);
    expect(zoom.original()).toBeNull();
    zoom.scaleBy(1.5);
    expect(zoom.original()).toBe(original('a'));
    expect(zoom.reset()).toBe(true);
    expect(zoom.whole()).toBe(true);
    expect(zoom.reset()).toBe(false);
    expect(zoom.original()).toBe(original('a'));
    zoom.scaleBy(1.5);
    show(photo('b'));
    expect(zoom.whole()).toBe(true);
    expect(zoom.original()).toBeNull();
  });

  it('takes the original from where the page has its pictures', () => {
    TestBed.resetTestingModule();
    const picture = (id: string, what: string, version: number) => `/link/${id}/${what}/${version}`;
    TestBed.configureTestingModule({
      providers: [
        PhotoZoom,
        { provide: PICTURE_SOURCE, useValue: { picture, video: (id: string) => id } },
      ],
    });
    const zoom = TestBed.inject(PhotoZoom);
    zoom.photo.set(photo('a', { pictureVersion: 2 }));
    zoom.picture.set({ width: 1440, height: 960 });
    zoom.stage.set({ width: 1000, height: 600 });
    zoom.scaleBy(2);
    expect(zoom.original()).toBe('/link/a/file/2');
  });

  it('a change of the same photo keeps the zoom', () => {
    const { zoom, show, width } = setup();
    zoom.scaleBy(2);
    show(photo('a'));
    expect(width()).toBe(1800);
    expect(zoom.original()).toBe(original('a'));
  });

  it('rests while the photo is turned on the screen', () => {
    const { zoom } = setup();
    zoom.scaleBy(2);
    zoom.turning.set(true);
    expect([zoom.zoomable(), zoom.whole(), zoom.original()]).toEqual([false, true, null]);
    zoom.scaleBy(2);
    expect(zoom.place()).toBeNull();
  });

  it('a turned photo is another picture: it begins whole, and has a file of its own', () => {
    const { zoom, show } = setup(photo('a', { mime: 'image/heic' }));
    zoom.scaleBy(2);
    zoom.failed(original('a'));
    // The copy of a HEIC is a JPEG, which this browser shows.
    show(photo('a', { width: 2000, height: 3000, pictureVersion: 1 }));
    expect(zoom.whole()).toBe(true);
    zoom.scaleBy(2);
    expect(zoom.original()).toBe('/api/v1/assets/a/file?v=1');
  });

  it('goes to 100% and back, and no further than 200%', () => {
    const { zoom, width } = setup();
    zoom.toggle({ x: 500, y: 300 });
    expect(width()).toBe(3000);
    expect(zoom.atLimit()).toBe(false);
    zoom.toggle({ x: 500, y: 300 });
    expect(zoom.whole()).toBe(true);
    zoom.scaleBy(99);
    expect(width()).toBe(6000);
    expect(zoom.atLimit()).toBe(true);
  });

  it('steps in and out end at the whole photo, and small ones add up', () => {
    const { zoom, width } = setup();
    for (let i = 0; i < 100; i++) zoom.scaleBy(1.005);
    expect(width()).toBe(Math.round(900 * 1.005 ** 100));
    // As good as whole: it would look so, and could not be paged.
    zoom.scaleBy(1.01 / 1.005 ** 100);
    expect(zoom.whole()).toBe(true);
  });

  it('counts by the density of the screen', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const { zoom, width } = setup();
    zoom.toggle({ x: 500, y: 300 });
    expect(width()).toBe(1500);
  });

  it('a resize keeps how large it is against the whole, and the middle', () => {
    const { zoom } = setup();
    zoom.scaleBy(2);
    zoom.stage.set({ width: 500, height: 300 });
    const { left, width } = zoom.place()!;
    expect(width).toBeCloseTo(900);
    expect((250 - left) / width).toBeCloseTo(0.5);
  });

  describe('which originals are asked for', () => {
    const asked = (mime: string) => {
      const { zoom } = setup(photo('a', { mime }));
      zoom.scaleBy(2);
      return zoom.original() !== null;
    };

    it('those that a browser shows, and HEIC, which some do', () => {
      for (const type of ['jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif']) {
        expect(asked(`image/${type}`), type).toBe(true);
      }
    });

    it('not a RAW or a TIFF, which are enlarged from the preview', () => {
      expect(asked('image/x-adobe-dng')).toBe(false);
      expect(asked('image/tiff')).toBe(false);
      const { zoom, width } = setup(photo('a', { mime: 'image/x-adobe-dng' }));
      zoom.scaleBy(99);
      // 200% of the preview's 1440 is over three times the whole photo.
      expect(width()).toBe(2880);
    });

    it('HEIC until one fails, on any photo and in any viewer', () => {
      const { zoom, show, width } = setup(photo('a', { mime: 'image/heic' }));
      zoom.scaleBy(99);
      expect(width()).toBe(6000);
      zoom.failed(original('a'));
      expect(zoom.original()).toBeNull();
      // Down to the limit of the preview.
      expect(width()).toBe(2880);
      show(photo('b', { mime: 'image/heif' }));
      zoom.scaleBy(2);
      expect(zoom.original()).toBeNull();
      const another = TestBed.runInInjectionContext(() => new PhotoZoom());
      another.photo.set(photo('c', { mime: 'image/heic' }));
      another.picture.set({ width: 1440, height: 960 });
      another.stage.set({ width: 1000, height: 600 });
      another.scaleBy(2);
      expect(another.original()).toBeNull();
    });

    it('a JPEG that failed says nothing about the others', () => {
      const { zoom, show } = setup();
      zoom.scaleBy(2);
      zoom.failed(original('a'));
      expect(zoom.original()).toBeNull();
      show(photo('b'));
      zoom.scaleBy(2);
      expect(zoom.original()).toBe(original('b'));
    });

    it('a failure of the photo before is nobody’s', () => {
      const { zoom, show } = setup(photo('a', { mime: 'image/heic' }));
      zoom.scaleBy(2);
      show(photo('b', { mime: 'image/heic' }));
      zoom.scaleBy(2);
      zoom.failed(original('a'));
      expect(zoom.original()).toBe(original('b'));
    });
  });
});
