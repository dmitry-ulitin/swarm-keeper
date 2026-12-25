import { Component, type ElementRef, computed, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonthView } from '../data-access';
import { tile } from './testing';
import { layoutTimeline } from './timeline-layout';
import { TimelineView } from './timeline-view';

const month = (name: string, count: number, loaded = true): MonthView => ({
  month: name,
  photos: count,
  videos: 0,
  ratio: count,
  items: loaded
    ? Array.from({ length: count }, (_, i) =>
        tile(`${name}-${i}`, `${name}-02T10:00:00.000`, { width: 200, height: 200 }),
      )
    : [],
  status: loaded ? 'ready' : 'idle',
  cursor: null,
  stale: false,
});

/** The canvas begins 300px down the page; the sticky heading covers the first 100px of the window. */
const CANVAS = 300;
const HEAD = 100;

@Component({
  template: `<header #head></header>
    <div #canvas data-canvas [style.block-size.px]="layout().height"></div>`,
})
class Page {
  readonly months = signal([month('2024-03', 50, false), month('2024-02', 50)]);
  readonly layout = computed(() =>
    layoutTimeline(this.months(), { width: 600, rowHeight: 200, gap: 2, heading: 50 }),
  );
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  private readonly head = viewChild<ElementRef<HTMLElement>>('head');
  readonly view = new TimelineView({ canvas: this.canvas, head: this.head, layout: this.layout });
}

const root = document.documentElement;
const locked = () => root.classList.contains('cdk-global-scrollblock');

describe('TimelineView', () => {
  let scrollY = 0;
  /** The furthest the page scrolls. */
  let limit = Infinity;
  let moves: number[] = [];
  /** The heading's height now: a bar takes its place, a row of conditions is added to it. */
  let head = HEAD;
  let resized: (() => void)[] = [];

  beforeEach(() => {
    scrollY = 0;
    limit = Infinity;
    moves = [];
    head = HEAD;
    resized = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    vi.spyOn(window, 'scrollBy').mockImplementation(((options: ScrollToOptions) => {
      // A page fixed in place does not scroll.
      if (locked()) return;
      moves.push(options.top!);
      expect(options.behavior).toBe('instant');
      scrollY = Math.min(Math.max(scrollY + options.top!, 0), limit);
      window.dispatchEvent(new Event('scroll'));
    }) as typeof window.scrollBy);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.tagName === 'HEADER' ? head : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.hasAttribute('data-canvas')) return { top: 0 } as DOMRect;
      const above = CANVAS - HEAD + head;
      return { top: above - (locked() ? -parseFloat(root.style.top) : scrollY) } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    root.style.top = '';
    root.classList.remove('cdk-global-scrollblock');
  });

  async function setup() {
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const user = vi.fn();
    page.view.onUserScroll(user);
    const scroll = async (to: number) => {
      scrollY = to;
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
    };
    return { fixture, page, view: page.view, user, scroll };
  }

  it('top is the canvas position under the heading', async () => {
    const { view, scroll } = await setup();
    expect(view.top()).toBe(0);
    await scroll(150);
    // The canvas has not reached the heading yet.
    expect(view.top()).toBe(0);
    await scroll(1200);
    expect(view.top()).toBe(1000);
    expect(view.height()).toBe(window.innerHeight - HEAD);
    expect(view.start()).toBe(HEAD);
    expect(moves).toEqual([]);
  });

  it('moves the window once by what a month above grew', async () => {
    const { page, view, scroll, fixture } = await setup();
    const february = page.layout().blocks[1]!;
    await scroll(february.rows[3]!.top + 200);
    page.months.set([month('2024-03', 50), page.months()[1]!]);
    await fixture.whenStable();
    const grown = page.layout().blocks[1]!.top - february.top;
    expect(Math.abs(grown)).toBeGreaterThan(1);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toBeCloseTo(grown);
    expect(view.top()).toBeCloseTo(february.rows[3]!.top + grown);
  });

  describe('a heading that changes its height', () => {
    /** The browser reports it once the page is laid out, before it is painted. */
    const resize = (to: number) => {
      head = to;
      for (const callback of resized) callback();
    };
    const canvas = () => document.querySelector('[data-canvas]')!.getBoundingClientRect().top;

    it('keeps the tiles where they are, in the same frame', async () => {
      const { view, fixture, scroll } = await setup();
      document.body.append(fixture.nativeElement);
      await scroll(1200);
      const before = canvas();
      // A row of conditions, then the lower selection bar in the heading's place.
      for (const to of [HEAD + 36, HEAD - 20, HEAD]) {
        resize(to);
        expect(canvas()).toBe(before);
        expect(view.top()).toBe(1000 + to - HEAD);
        await fixture.whenStable();
        expect(canvas()).toBe(before);
      }
      expect(moves).toEqual([36, -56, 20]);
    });

    it('at the very top nothing scrolls', async () => {
      const { view, fixture } = await setup();
      document.body.append(fixture.nativeElement);
      resize(HEAD + 36);
      await fixture.whenStable();
      expect([scrollY, view.top()]).toEqual([0, 0]);
      expect(view.start()).toBe(HEAD + 36);
    });
  });

  it('follows the shell’s header, whose height comes after the first measuring', async () => {
    const { view, fixture } = await setup();
    expect(view.start()).toBe(HEAD);
    // The page's style: `top: var(--shell-bar-h)`.
    fixture.nativeElement.querySelector('header').style.top = '77px';
    root.style.setProperty('--shell-bar-h', '77px');
    await fixture.whenStable();
    expect(view.start()).toBe(77 + HEAD);
    root.style.removeProperty('--shell-bar-h');
  });

  it('stays at the very top when something is added above', async () => {
    const { page, view, fixture } = await setup();
    page.months.update((months) => [month('2024-04', 3), ...months]);
    await fixture.whenStable();
    expect(moves).toEqual([]);
    expect(view.top()).toBe(0);
  });

  it('holds the place behind a dialog, which fixes the page, and after it', async () => {
    const { page, view, user, scroll, fixture } = await setup();
    const february = page.layout().blocks[1]!;
    await scroll(february.rows[3]!.top + 200);
    const canvas = () => document.querySelector('[data-canvas]')!.getBoundingClientRect().top;
    document.body.append(fixture.nativeElement);
    const place = () => page.layout().blocks[1]!.rows[3]!.top + canvas();
    const before = place();
    user.mockClear();
    // As Material's dialogs do it.
    const y = scrollY;
    root.style.top = `${-y}px`;
    root.classList.add('cdk-global-scrollblock');
    scrollY = 0;
    window.dispatchEvent(new Event('scroll'));
    page.months.set([month('2024-03', 50), page.months()[1]!]);
    await fixture.whenStable();
    expect(place()).toBeCloseTo(before);
    root.style.top = '';
    root.classList.remove('cdk-global-scrollblock');
    scrollY = y;
    await Promise.resolve();
    window.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(place()).toBeCloseTo(before);
    expect(view.top()).toBeCloseTo(page.layout().blocks[1]!.rows[3]!.top);
    expect(user).not.toHaveBeenCalled();
  });

  it('goes where it is told, and our own moves are not the person’s', async () => {
    const { view, user, scroll, fixture } = await setup();
    view.scrollTo(2000);
    await fixture.whenStable();
    expect(scrollY).toBe(2200);
    expect(view.top()).toBe(2000);
    expect(user).not.toHaveBeenCalled();
    await scroll(2300);
    expect(user).toHaveBeenCalledTimes(1);
    // The very top is the top of the page, heading and all.
    view.scrollTo(0);
    await fixture.whenStable();
    expect(scrollY).toBe(0);
  });

  it('settles for the end of the page', async () => {
    const { view, fixture, user } = await setup();
    limit = 900;
    view.scrollTo(1e9);
    await fixture.whenStable();
    expect(scrollY).toBe(900);
    expect(view.top()).toBe(700);
    expect(moves).toHaveLength(1);
    expect(user).not.toHaveBeenCalled();
  });

  it('turns the browser’s own scroll anchoring off while it lives', async () => {
    const { fixture } = await setup();
    const style = document.documentElement.style;
    expect(style.getPropertyValue('overflow-anchor')).toBe('none');
    fixture.destroy();
    expect(style.getPropertyValue('overflow-anchor')).toBe('');
  });
});
