import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StageGestures } from './stage-gestures';

@Component({
  imports: [StageGestures],
  template: `<div
    skStageGestures
    data-test="stage"
    [photo]="photo()"
    [zoomable]="zoomable()"
    [whole]="whole()"
    [held]="held()"
    (resized)="resized($event)"
    (swiped)="swiped($event)"
    (moved)="moved($event)"
    (scaled)="scaled($event)"
    (toggled)="toggled($event)"
  >
    <p>photo</p>
    @if (there()) {
      <button type="button" (click)="clicked()">frame</button>
    }
    <a href="#there">link</a>
    <video></video>
    <div data-own-drag>layer</div>
    <input />
  </div>`,
})
class Host {
  readonly photo = signal(true);
  readonly there = signal(true);
  readonly zoomable = signal(true);
  readonly whole = signal(true);
  readonly held = signal(false);
  readonly resized = vi.fn();
  readonly swiped = vi.fn();
  readonly moved = vi.fn();
  readonly scaled = vi.fn();
  readonly toggled = vi.fn();
  readonly clicked = vi.fn();
}

describe('StageGestures', () => {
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
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function setup(
    o: { photo?: boolean; zoomable?: boolean; whole?: boolean; held?: boolean } = {},
  ) {
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.photo.set(o.photo ?? true);
    host.zoomable.set(o.zoomable ?? true);
    host.whole.set(o.whole ?? true);
    host.held.set(o.held ?? false);
    await fixture.whenStable();
    document.body.append(fixture.nativeElement as HTMLElement);
    const stage = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[data-test="stage"]',
    )!;
    // 1000 by 600 inside a padding of 8, which begins at (20, 10).
    stage.style.padding = '8px';
    stage.getBoundingClientRect = () => new DOMRect(12, 2, 1016, 616);
    const capture = vi.fn();
    stage.setPointerCapture = capture;
    const on = (what: string) => stage.querySelector<HTMLElement>(what)!;
    const send = (
      type: string,
      x: number,
      y: number,
      init: MouseEventInit & { id?: number; touch?: boolean } = {},
      target: Element = on('p'),
    ) => {
      const event = new MouseEvent(type, {
        ...{ clientX: x, clientY: y, bubbles: true, cancelable: true },
        // The button is held on the way.
        ...{ buttons: type === 'pointermove' ? 1 : 0 },
        ...init,
      });
      Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 });
      Object.defineProperty(event, 'pointerType', { value: init.touch ? 'touch' : 'mouse' });
      target.dispatchEvent(event);
      return event;
    };
    const wheel = (init: WheelEventInit, target: Element = on('p')) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event;
    };
    const safari = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: 520, clientY: 310 });
      on('p').dispatchEvent(event);
      return event;
    };
    const drag = (points: [number, number][], init = {}, target?: Element) => {
      send('pointerdown', ...points[0]!, init, target);
      for (const point of points.slice(1)) send('pointermove', ...point, init, target);
      send('pointerup', ...points.at(-1)!, init, target);
    };
    /** Changes an input of the directive. */
    const set = (name: 'there' | 'zoomable' | 'whole' | 'held', value: boolean) => {
      host[name].set(value);
      fixture.detectChanges();
    };
    return { host, stage, set, on, send, wheel, safari, drag, capture };
  }
  const factor = (host: Host, call = 0) => host.scaled.mock.calls[call]![0].by as number;

  it('tells the size inside the padding', async () => {
    const { host } = await setup();
    resize(1000, 600);
    expect(host.resized).toHaveBeenCalledExactlyOnceWith({ width: 1000, height: 600 });
  });

  describe('a wheel', () => {
    it('zooms towards the pointer, and the page stays', async () => {
      const { host, wheel } = await setup();
      const event = wheel({ deltaY: -100, clientX: 295, clientY: 160 });
      expect(factor(host)).toBeCloseTo(Math.exp(0.15));
      expect(host.scaled.mock.calls[0]![0].at).toEqual({ x: 275, y: 150 });
      expect(event.defaultPrevented).toBe(true);
      wheel({ deltaY: 100 });
      expect(factor(host, 1)).toBeCloseTo(Math.exp(-0.15));
    });

    it('counts lines', async () => {
      const { host, wheel } = await setup();
      wheel({ deltaY: -3, deltaMode: 1 });
      expect(factor(host)).toBeCloseTo(Math.exp(48 * 0.0015));
    });

    it('with ctrlKey is a pinch of a trackpad, or a mouse whose step is not a leap', async () => {
      const { host, wheel } = await setup();
      wheel({ deltaY: -10, ctrlKey: true });
      expect(factor(host)).toBeCloseTo(Math.exp(0.1));
      wheel({ deltaY: -500, ctrlKey: true });
      expect(factor(host, 1)).toBeCloseTo(Math.exp(0.5));
    });

    it('is left alone over what does not zoom', async () => {
      const { host, wheel } = await setup({ photo: false, zoomable: false });
      expect(wheel({ deltaY: -100 }).defaultPrevented).toBe(false);
      expect(host.scaled).not.toHaveBeenCalled();
    });
  });

  describe('a pinch in Safari', () => {
    it('zooms the photo and not the page', async () => {
      const { host, safari } = await setup();
      expect(safari('gesturestart', 1).defaultPrevented).toBe(true);
      expect(safari('gesturechange', 1.2).defaultPrevented).toBe(true);
      safari('gesturechange', 1.5);
      expect(factor(host)).toBeCloseTo(1.2);
      expect(factor(host, 1)).toBeCloseTo(1.25);
      expect(host.scaled.mock.calls[0]![0].at).toEqual({ x: 500, y: 300 });
    });

    it('is not counted twice on a phone, which sends fingers too', async () => {
      const { host, send, safari } = await setup();
      send('pointerdown', 100, 100, { touch: true });
      safari('gesturestart', 1);
      expect(safari('gesturechange', 1.2).defaultPrevented).toBe(true);
      expect(host.scaled).not.toHaveBeenCalled();
    });
  });

  describe('two fingers', () => {
    it('zoom by their distance at their middle, and move with it', async () => {
      const { host, send } = await setup();
      send('pointerdown', 220, 210, { id: 1, touch: true });
      send('pointerdown', 320, 210, { id: 2, touch: true });
      send('pointermove', 370, 210, { id: 2, touch: true });
      expect(factor(host)).toBeCloseTo(1.5);
      expect(host.scaled.mock.calls[0]![0].at).toEqual({ x: 275, y: 200 });
      expect(host.moved).toHaveBeenCalledExactlyOnceWith({ x: 25, y: 0 });
    });

    it('do not page, and the one that stays drags on', async () => {
      const { host, set, send } = await setup();
      send('pointerdown', 820, 210, { id: 1, touch: true });
      send('pointerdown', 920, 210, { id: 2, touch: true });
      send('pointermove', 960, 210, { id: 2, touch: true });
      send('pointerup', 960, 210, { id: 2, touch: true });
      set('whole', false);
      host.moved.mockClear();
      send('pointermove', 120, 215, { id: 1, touch: true });
      expect(host.moved).toHaveBeenCalledExactlyOnceWith({ x: -700, y: 5 });
      set('whole', true);
      send('pointerup', 120, 215, { id: 1, touch: true });
      expect(host.swiped).not.toHaveBeenCalled();
    });
  });

  describe('a drag', () => {
    it('moves what is enlarged, from the first px once it is one, and never pages', async () => {
      const { host, send } = await setup({ whole: false });
      send('pointerdown', 700, 300);
      send('pointermove', 697, 300);
      expect(host.moved).not.toHaveBeenCalled();
      send('pointermove', 690, 302);
      expect(host.moved).toHaveBeenLastCalledWith({ x: -10, y: 2 });
      send('pointermove', 100, 302);
      expect(host.moved).toHaveBeenLastCalledWith({ x: -590, y: 0 });
      send('pointerup', 100, 302);
      expect(host.swiped).not.toHaveBeenCalled();
    });

    it('across a whole photo pages when it is a quarter of the stage and level', async () => {
      const { host, drag } = await setup();
      drag([
        [600, 300],
        [360, 300],
      ]);
      drag([
        [600, 100],
        [300, 500],
      ]);
      expect(host.swiped).not.toHaveBeenCalled();
      drag([
        [600, 300],
        [330, 310],
      ]);
      expect(host.swiped).toHaveBeenLastCalledWith('next');
      drag([
        [100, 300],
        [400, 310],
      ]);
      expect(host.swiped).toHaveBeenLastCalledWith('previous');
      expect(host.moved).not.toHaveBeenCalled();
    });

    it('does not page while held, or while something is typed', async () => {
      const v = await setup({ held: true });
      const swipe = () =>
        v.drag([
          [600, 300],
          [100, 300],
        ]);
      swipe();
      v.set('held', false);
      v.on('input').focus();
      swipe();
      expect(v.host.swiped).not.toHaveBeenCalled();
      v.on('input').blur();
      swipe();
      expect(v.host.swiped).toHaveBeenCalledOnce();
    });

    it('that began on a whole photo does not page when it is enlarged on the way', async () => {
      const { host, set, send } = await setup();
      send('pointerdown', 600, 300);
      set('whole', false);
      send('pointerup', 100, 300);
      expect(host.swiped).not.toHaveBeenCalled();
    });

    it('from a frame takes the pointer, and its click does not reach the frame', async () => {
      const { host, on, send, capture } = await setup({ whole: false });
      const frame = on('button');
      send('pointerdown', 300, 300, {}, frame);
      send('pointerup', 300, 300, {}, frame);
      frame.click();
      expect(capture).not.toHaveBeenCalled();
      expect(host.clicked).toHaveBeenCalledOnce();

      send('pointerdown', 300, 300, {}, frame);
      send('pointermove', 340, 300, {}, frame);
      send('pointerup', 340, 300, {}, frame);
      frame.click();
      expect(capture).toHaveBeenCalledExactlyOnceWith(1);
      expect(host.clicked).toHaveBeenCalledOnce();
    });

    it('that no click followed does not swallow a later one', async () => {
      const { host, on, drag } = await setup({ whole: false });
      vi.useFakeTimers();
      drag([
        [300, 300],
        [400, 300],
      ]);
      vi.runAllTimers();
      on('button').click();
      expect(host.clicked).toHaveBeenCalledOnce();
    });

    it('is left to a layer with its own, to a video, and to other buttons of the mouse', async () => {
      const { host, set, on, drag } = await setup({ whole: false });
      const path: [number, number][] = [
        [600, 300],
        [100, 300],
      ];
      drag(path, {}, on('[data-own-drag]'));
      drag(path, { button: 2 });
      expect(host.moved).not.toHaveBeenCalled();
      set('zoomable', false);
      set('whole', true);
      drag(path, {}, on('video'));
      expect(host.swiped).not.toHaveBeenCalled();
    });

    it('that is cancelled is over', async () => {
      const { host, send } = await setup({ whole: false });
      send('pointerdown', 600, 300, { touch: true });
      send('pointercancel', 600, 300, { touch: true });
      send('pointermove', 100, 300, { touch: true });
      send('pointerup', 100, 300, { touch: true });
      expect(host.moved).not.toHaveBeenCalled();
      expect(host.swiped).not.toHaveBeenCalled();
    });
  });

  describe('a release that is not heard of', () => {
    it('ends the drag as soon as the mouse comes back with no button held', async () => {
      const { host, send } = await setup({ whole: false });
      send('pointerdown', 700, 300);
      send('pointermove', 600, 300, { buttons: 0 });
      send('pointermove', 500, 300, { buttons: 0 });
      expect(host.moved).not.toHaveBeenCalled();
    });

    it('is none of a press with Ctrl, which opens the menu of a Mac', async () => {
      const { host, send } = await setup({ whole: false });
      send('pointerdown', 700, 300, { ctrlKey: true });
      send('pointermove', 600, 300);
      expect(host.moved).not.toHaveBeenCalled();
    });
  });

  describe('the zoom of the page itself', () => {
    const page = (scale: number) => {
      const viewport = Object.assign(new EventTarget(), { scale });
      vi.stubGlobal('visualViewport', viewport);
      return (next: number) => {
        viewport.scale = next;
        viewport.dispatchEvent(new Event('resize'));
      };
    };

    it('does not begin while the photo is on its way', async () => {
      const { host, stage, wheel, safari } = await setup({ zoomable: false });
      expect(stage.style.touchAction).toBe('none');
      expect(wheel({ deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(true);
      expect(safari('gesturestart', 1).defaultPrevented).toBe(true);
      expect(safari('gesturechange', 1.5).defaultPrevented).toBe(true);
      expect(host.scaled).not.toHaveBeenCalled();
    });

    it('is the browser’s over a video', async () => {
      const { stage, safari } = await setup({ photo: false, zoomable: false });
      expect(stage.style.touchAction).toBe('pan-y pinch-zoom');
      expect(safari('gesturestart', 1).defaultPrevented).toBe(false);
    });

    it('can be taken back over a photo, which zooms again afterwards', async () => {
      const zoomed = page(3);
      const { host, stage, wheel, safari, send, set } = await setup();
      expect(stage.style.touchAction).toBe('pan-x pan-y pinch-zoom');
      expect(wheel({ deltaY: 10, ctrlKey: true }).defaultPrevented).toBe(false);
      expect(safari('gesturestart', 1).defaultPrevented).toBe(false);
      expect(safari('gesturechange', 0.5).defaultPrevented).toBe(false);
      send('pointerdown', 220, 210, { id: 1, touch: true });
      send('pointerdown', 320, 210, { id: 2, touch: true });
      send('pointermove', 370, 210, { id: 2, touch: true });
      send('pointercancel', 220, 210, { id: 1, touch: true });
      send('pointercancel', 370, 210, { id: 2, touch: true });
      expect(host.scaled).not.toHaveBeenCalled();
      expect(host.moved).not.toHaveBeenCalled();
      zoomed(1);
      set('there', true);
      expect(stage.style.touchAction).toBe('none');
      expect(wheel({ deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(true);
      expect(host.scaled).toHaveBeenCalledOnce();
    });
  });

  describe('twice', () => {
    it.each([false, true])(
      'on a button that goes with the first press, nothing happens (touch: %s)',
      async (touch) => {
        const { host, on, set, send } = await setup();
        const press = (target?: Element) => {
          send('pointerdown', 300, 300, { touch }, target);
          send('pointerup', 300, 300, { touch }, target);
        };
        press(on('button'));
        set('there', false);
        press();
        send('dblclick', 300, 300);
        // Somebody who pages in a hurry presses more often than there are photos.
        press();
        send('dblclick', 300, 300);
        expect(host.toggled).not.toHaveBeenCalled();
      },
    );

    it('a drag that began on a button is no press of it', async () => {
      const { host, on, drag } = await setup({ whole: false });
      drag(
        [
          [300, 300],
          [200, 300],
        ],
        { touch: true },
        on('button'),
      );
      drag([[300, 300]], { touch: true });
      drag([[300, 300]], { touch: true });
      expect(host.toggled).toHaveBeenCalledOnce();
    });

    it('later presses on the photo itself count again', async () => {
      const { host, on, set, send, drag } = await setup();
      vi.useFakeTimers();
      drag([[300, 300]], {}, on('button'));
      set('there', false);
      vi.advanceTimersByTime(600);
      drag([[300, 300]]);
      drag([[300, 300]]);
      send('dblclick', 300, 300);
      expect(host.toggled).toHaveBeenCalledOnce();
    });

    it('a double click toggles at its point', async () => {
      const { host, send } = await setup();
      send('dblclick', 295, 160);
      expect(host.toggled).toHaveBeenCalledExactlyOnceWith({ x: 275, y: 150 });
    });

    it('two taps toggle once, though a double click follows them', async () => {
      const { host, send, drag } = await setup();
      drag([[295, 160]], { touch: true });
      drag([[300, 165]], { touch: true });
      send('dblclick', 300, 165);
      expect(host.toggled).toHaveBeenCalledExactlyOnceWith({ x: 280, y: 155 });
      drag([[300, 165]], { touch: true });
      expect(host.toggled).toHaveBeenCalledOnce();
    });

    it('two taps far apart, or slow ones, do not', async () => {
      const { host, drag } = await setup();
      vi.useFakeTimers();
      drag([[295, 160]], { touch: true });
      drag([[395, 160]], { touch: true });
      vi.advanceTimersByTime(400);
      drag([[395, 160]], { touch: true });
      expect(host.toggled).not.toHaveBeenCalled();
    });

    it('on a button, a link or a video, or over what does not zoom, nothing happens', async () => {
      const { host, set, on, send, drag } = await setup();
      for (const what of ['button', 'a', 'video']) {
        send('dblclick', 300, 300, {}, on(what));
        drag([[300, 300]], { touch: true }, on(what));
        drag([[300, 300]], { touch: true }, on(what));
      }
      set('zoomable', false);
      send('dblclick', 300, 300);
      expect(host.toggled).not.toHaveBeenCalled();
    });
  });
});
