import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FaceFrames, type FrameFace } from '../ui';
import { fileLoader } from './testing';

@Component({
  imports: [FaceFrames],
  template: `<sk-face-frames
    [faces]="faces()"
    [selected]="selected()"
    [width]="width()"
    [height]="height()"
    [place]="place()"
    [drawing]="drawing()"
    (picked)="picked($event)"
    (drawn)="drawn($event)"
  />`,
})
class Host {
  readonly faces = signal<FrameFace[]>([
    { id: 'n', x: 0.1, y: 0.25, w: 0.2, h: 0.5, state: 'named', person: { name: 'Valya' } },
    { id: 's', x: 0.4, y: 0.25, w: 0.2, h: 0.5, state: 'suggested', person: { name: 'Kolya' } },
    { id: 'o', x: 0.7, y: 0.25, w: 0.2, h: 0.5, state: 'open', person: null },
  ]);
  readonly selected = signal<string | null>(null);
  readonly width = signal(3000);
  readonly height = signal(2000);
  readonly place = signal<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  readonly drawing = signal(false);
  readonly picked = vi.fn();
  readonly drawn = vi.fn();
}

describe('FaceFrames', () => {
  let resize: (width: number, height: number) => void = () => undefined;
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: unknown[]) => void) {
          resize = (width, height) => callback([{ contentRect: { width, height } }]);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function setup(lang: 'en' | 'ru' = 'en') {
    TestBed.configureTestingModule({
      providers: [provideWebCore(), fileLoader, provideTranslocoScope('gallery')],
    });
    TestBed.inject(AppearanceService).setLang(lang);
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    const size = async (width: number, height: number) => {
      resize(width, height);
      await fixture.whenStable();
    };
    await size(600, 600);
    const frames = () => [...el.querySelectorAll<HTMLElement>('[data-test="face-frame"]')];
    const at = (i: number) => {
      const { left, top, width, height } = frames()[i]!.style;
      return [left, top, width, height].map((px) => Math.round(parseFloat(px)));
    };
    const layer = () => el.querySelector<HTMLElement>('[data-test="face-draw"]');
    const point = async (type: string, x: number, y: number, init: PointerEventInit = {}) => {
      const event = new MouseEvent(type, {
        ...{ clientX: x, clientY: y, bubbles: true, cancelable: true },
        ...init,
      });
      Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
      layer()!.dispatchEvent(event);
      await fixture.whenStable();
      return event;
    };
    return { fixture, host, el, frames, at, size, layer, point };
  }

  it('frames lie on the picture as shown, also after a resize and on a portrait one', async () => {
    const v = await setup();
    // 600 by 400 with bands of 100 above and below.
    expect(v.at(0)).toEqual([60, 200, 120, 200]);
    await v.size(300, 600);
    expect(v.at(0)).toEqual([30, 250, 60, 100]);
    v.host.width.set(2000);
    v.host.height.set(4000);
    await v.size(600, 600);
    expect(v.at(0)).toEqual([180, 150, 60, 300]);
  });

  it('are buttons with the name, from left to right; those without one are dashed', async () => {
    const v = await setup();
    expect(v.frames().map((f) => f.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
    expect(v.frames().map((f) => f.getAttribute('aria-label'))).toEqual([
      'Valya',
      'Is this Kolya?',
      'Who is this?',
    ]);
    expect(v.frames().map((f) => f.textContent?.trim())).toEqual([
      'Valya',
      'Kolya?',
      'Who is this?',
    ]);
    expect(v.frames().map((f) => f.classList.contains('dashed'))).toEqual([false, true, true]);
  });

  it('a pressed one is picked, and the selected one stands out', async () => {
    const v = await setup('ru');
    v.frames()[1]!.click();
    expect(v.host.picked).toHaveBeenCalledExactlyOnceWith('s');
    v.host.selected.set('s');
    await v.fixture.whenStable();
    expect(v.frames().map((f) => f.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(v.frames().map((f) => f.classList.contains('on'))).toEqual([false, true, false]);
    expect(v.frames()[2]!.getAttribute('aria-label')).toBe('Кто это?');
  });

  it('a frame is drawn by dragging, and shown on the way', async () => {
    const v = await setup();
    expect(v.layer()).toBeNull();
    v.host.drawing.set(true);
    await v.fixture.whenStable();
    const down = await v.point('pointerdown', 180, 300);
    // Neither the focus nor a mouse click made up from the touch follows.
    expect(down.defaultPrevented).toBe(true);
    await v.point('pointermove', 60, 140);
    const rubber = v.el.querySelector<HTMLElement>('[data-test="face-rubber"]')!;
    expect(rubber.style.width).toBe('120px');
    // Another finger does not count.
    await v.point('pointerdown', 10, 110, { pointerId: 2 });
    await v.point('pointermove', 590, 490, { pointerId: 2 });
    await v.point('pointerup', 590, 490, { pointerId: 2 });
    expect(v.host.drawn).not.toHaveBeenCalled();
    await v.point('pointerup', 60, 140);
    expect(v.host.drawn).toHaveBeenCalledTimes(1);
    const box = v.host.drawn.mock.calls[0]![0];
    expect([box.x, box.y, box.w, box.h].map((n: number) => +n.toFixed(3))).toEqual([
      0.1, 0.1, 0.2, 0.4,
    ]);
    expect(v.el.querySelector('[data-test="face-rubber"]')).toBeNull();
  });

  it('drawing ended in the middle of a drag begins anew', async () => {
    const v = await setup();
    const drawing = async (on: boolean) => {
      v.host.drawing.set(on);
      await v.fixture.whenStable();
    };
    await drawing(true);
    await v.point('pointerdown', 60, 140);
    await v.point('pointermove', 180, 300);
    await drawing(false);
    await drawing(true);
    expect(v.el.querySelector('[data-test="face-rubber"]')).toBeNull();
    await v.point('pointerup', 590, 490);
    expect(v.host.drawn).not.toHaveBeenCalled();
    // A touch is another pointer every time.
    await v.point('pointerdown', 300, 300, { pointerId: 2 });
    await v.point('pointerup', 360, 340, { pointerId: 2 });
    expect(v.host.drawn).toHaveBeenCalledTimes(1);
    expect(v.host.drawn.mock.calls[0]![0].x).toBeCloseTo(0.5);
  });

  it('one under 2% of a side is dropped, and so is one the system took away', async () => {
    const v = await setup();
    v.host.drawing.set(true);
    await v.fixture.whenStable();
    await v.point('pointerdown', 100, 200);
    await v.point('pointerup', 111, 300);
    await v.point('pointerdown', 100, 200);
    await v.point('pointerup', 200, 207);
    await v.point('pointerdown', 100, 200);
    await v.point('pointermove', 200, 300);
    await v.point('pointercancel', 200, 300);
    await v.point('pointerup', 200, 300);
    // Only the first button draws.
    await v.point('pointerdown', 100, 200, { button: 2 });
    await v.point('pointerup', 200, 300, { button: 2 });
    expect(v.host.drawn).not.toHaveBeenCalled();
    await v.point('pointerdown', 100, 200);
    await v.point('pointerup', 113, 209);
    expect(v.host.drawn).toHaveBeenCalledTimes(1);
  });

  describe('on an enlarged photo', () => {
    /** Twice the whole one, around its middle. */
    const PLACE = { left: -300, top: -100, width: 1200, height: 800 };

    it('they lie on the faces', async () => {
      const v = await setup();
      v.host.place.set(PLACE);
      await v.fixture.whenStable();
      expect(v.at(0)).toEqual([-180, 100, 240, 400]);
      expect(v.at(1)).toEqual([180, 100, 240, 400]);
    });

    it('one wholly out of sight is not there', async () => {
      const v = await setup();
      v.host.place.set({ ...PLACE, left: 0 });
      await v.fixture.whenStable();
      expect(v.frames().map((f) => f.getAttribute('aria-label'))).toEqual([
        'Valya',
        'Is this Kolya?',
      ]);
    });

    it('a new one is drawn in fractions of the photo', async () => {
      const v = await setup();
      v.host.place.set(PLACE);
      v.host.drawing.set(true);
      await v.fixture.whenStable();
      expect(v.layer()!.hasAttribute('data-own-drag')).toBe(true);
      await v.point('pointerdown', 0, 100);
      await v.point('pointerup', 300, 300);
      const { x, y, w, h } = v.host.drawn.mock.calls[0]![0];
      expect([x, y, w, h].map((n: number) => +n.toFixed(3))).toEqual([0.25, 0.25, 0.25, 0.25]);
    });
  });
});
