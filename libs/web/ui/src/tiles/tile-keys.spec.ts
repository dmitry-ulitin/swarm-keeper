import { Component, type ElementRef, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Arrow, type KeyRows, TileKeys, neighbour, pageKey } from './tile-keys';

const row = (...tiles: [string, number][]) => ({
  tiles: tiles.map(([id, width]) => ({ id, width })),
});

describe('neighbour', () => {
  const rows: KeyRows = [
    row(['a', 100], ['b', 200]),
    row(['c', 50], ['d', 50], ['e', 200]),
    null,
    row(['f', 300]),
  ];
  const go = (id: string, arrow: Arrow) => neighbour(rows, id, arrow, 2, null);

  it('left and right follow the reading order across rows', () => {
    expect(go('b', 'ArrowRight')).toMatchObject({ id: 'c' });
    expect(go('c', 'ArrowLeft')).toMatchObject({ id: 'b' });
    expect(go('a', 'ArrowLeft')).toBeNull();
  });

  it('down goes to the tile under the middle, and keeps the column', () => {
    expect(go('b', 'ArrowDown')).toEqual({ id: 'e', column: 202 });
    expect(go('a', 'ArrowDown')).toEqual({ id: 'c', column: 50 });
    expect(neighbour(rows, 'c', 'ArrowUp', 2, 202)).toEqual({ id: 'b', column: 202 });
  });

  it('stops at photos not loaded yet and at the ends', () => {
    expect(go('e', 'ArrowRight')).toBe('gap');
    expect(go('d', 'ArrowDown')).toBe('gap');
    expect(go('f', 'ArrowUp')).toBe('gap');
    expect(go('f', 'ArrowDown')).toBeNull();
    expect(go('gone', 'ArrowDown')).toBeNull();
  });
});

/** Rows of 100 px: `top` in the window follows from the row, the scroll and nothing else. */
@Component({
  template: `
    <input data-before />
    <div #canvas class="canvas" [tabindex]="keys.canvasTab()">
      @for (row of rows(); track $index) {
        @if (row) {
          <div>
            @for (tile of row.tiles; track tile.id) {
              <a
                [attr.data-id]="tile.id"
                [attr.data-row]="$index"
                [tabindex]="keys.tileTab(tile.id)"
                ><button tabindex="-1">x</button></a
              >
            }
          </div>
        }
      }
    </div>
  `,
})
class Page {
  readonly rows = signal<KeyRows>([
    row(['a', 100], ['b', 100]),
    row(['c', 100], ['d', 100]),
    row(['e', 100]),
  ]);
  readonly canSelect = signal(true);
  readonly toggle = vi.fn<(id: string) => void>();
  readonly stretch = vi.fn<(from: string, to: string, fresh: boolean) => void>();
  readonly open = vi.fn<(id: string) => void>();
  readonly star = vi.fn<(id: string) => void>();
  readonly more = vi.fn<(arrow: Arrow) => void>();
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');
  readonly keys = new TileKeys({
    canvas: this.canvas,
    rows: this.rows,
    gap: 2,
    canSelect: () => this.canSelect(),
    toggle: this.toggle,
    stretch: this.stretch,
    open: this.open,
    star: this.star,
    edge: () => 50,
    more: this.more,
  });
}

describe('TileKeys', () => {
  let scrollY = 0;

  beforeEach(() => {
    scrollY = 0;
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(300);
    vi.spyOn(window, 'scrollBy').mockImplementation(((o: ScrollToOptions) => {
      scrollY += o.top!;
    }) as typeof window.scrollBy);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const index = Number(this.closest('[data-id]')?.parentElement ? rowOf(this) : 0);
      const top = 60 + index * 100 - scrollY;
      return { top, bottom: top + 100 } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const rowOf = (el: HTMLElement) => {
    const line = el.closest('[data-id]')!.parentElement!;
    return Array.from(line.parentElement!.children).indexOf(line);
  };

  async function setup() {
    const fixture = TestBed.createComponent(Page);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const canvas = fixture.nativeElement.querySelector('.canvas') as HTMLElement;
    const outside = fixture.nativeElement.querySelector('[data-before]') as HTMLElement;
    const tile = (id: string) => canvas.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    const at = () => (document.activeElement as HTMLElement).dataset['id'] ?? null;
    const press = async (key: string, o: KeyboardEventInit = {}, on = document.activeElement!) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o });
      on.dispatchEvent(event);
      await fixture.whenStable();
      return event;
    };
    const set = async (rows: KeyRows) => {
      page.rows.set(rows);
      await fixture.whenStable();
    };
    const enter = async () => {
      canvas.focus();
      await fixture.whenStable();
    };
    return { fixture, page, canvas, outside, tile, at, press, set, enter };
  }

  it('Tab enters once, on the first tile on the screen, then on the one left', async () => {
    const { fixture, page, canvas, outside, at, press, enter, tile } = await setup();
    const stops = () =>
      [canvas, ...canvas.querySelectorAll<HTMLElement>('a')].filter((el) => el.tabIndex === 0);
    expect(stops()).toEqual([canvas]);
    scrollY = 100;
    await enter();
    expect(at()).toBe('c');
    expect(page.keys.inside()).toBe(true);
    expect(stops()).toEqual([tile('c')]);
    await press('ArrowRight');
    expect(at()).toBe('d');
    outside.focus();
    await fixture.whenStable();
    expect(page.keys.inside()).toBe(false);
    expect(stops()).toEqual([canvas]);
    await enter();
    expect(at()).toBe('d');
    // Scrolled away meanwhile: the first one on the screen again.
    outside.focus();
    scrollY = -300;
    await enter();
    expect(at()).toBe('a');
  });

  it('a click on the empty canvas moves no focus to a tile, but an arrow then does', async () => {
    const { canvas, at, press, enter } = await setup();
    canvas.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await enter();
    expect(at()).toBeNull();
    canvas.dispatchEvent(new Event('pointerup', { bubbles: true }));
    await press('ArrowDown');
    expect(at()).toBe('a');
  });

  it('Space selects, Enter opens, and the page does not scroll', async () => {
    const { page, enter, press, tile } = await setup();
    await enter();
    expect((await press(' ')).defaultPrevented).toBe(true);
    expect(page.toggle.mock.calls).toEqual([['a']]);
    expect((await press('Enter')).defaultPrevented).toBe(true);
    expect(page.open.mock.calls).toEqual([['a']]);
    const ring = tile('a').querySelector('button')!;
    expect((await press(' ', {}, ring)).defaultPrevented).toBe(false);
    expect((await press('Enter', {}, ring)).defaultPrevented).toBe(false);
    await press('Enter', { ctrlKey: true });
    await press('Enter', { metaKey: true });
    await press('Enter', { repeat: true });
    page.canSelect.set(false);
    await press(' ');
    expect(page.toggle).toHaveBeenCalledTimes(1);
    expect(page.open).toHaveBeenCalledTimes(1);
  });

  it('F stars the focused tile, on a Russian layout too; not with Ctrl, nor held down', async () => {
    const { page, enter, press, tile } = await setup();
    await enter();
    expect((await press('f', { code: 'KeyF' })).defaultPrevented).toBe(true);
    await press('а', { code: 'KeyF' });
    // Its star or ring was pressed and has the focus now.
    await press('f', { code: 'KeyF' }, tile('a').querySelector('button')!);
    expect(page.star.mock.calls).toEqual([['a'], ['a'], ['a']]);
    expect((await press('f', { code: 'KeyF', ctrlKey: true })).defaultPrevented).toBe(false);
    await press('f', { code: 'KeyF', metaKey: true });
    await press('f', { code: 'KeyF', repeat: true });
    await press('d', { code: 'KeyD' });
    expect(page.star).toHaveBeenCalledTimes(3);
  });

  it('Shift+arrows stretch from the tile where Shift was pressed', async () => {
    const { page, canvas, at, enter, press } = await setup();
    await enter();
    await press('ArrowRight', { shiftKey: true });
    await press('ArrowRight', { shiftKey: true });
    expect(page.stretch.mock.calls).toEqual([
      ['a', 'b', true],
      ['a', 'c', false],
    ]);
    canvas.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    await press('ArrowLeft', { shiftKey: true });
    expect(page.stretch).toHaveBeenLastCalledWith('c', 'b', true);
    page.canSelect.set(false);
    await press('ArrowRight', { shiftKey: true });
    expect(at()).toBe('c');
    expect(page.stretch).toHaveBeenCalledTimes(3);
  });

  it('Up and Down keep to the column they started in', async () => {
    const { at, set, enter, press } = await setup();
    await set([row(['a', 100], ['b', 100]), row(['c', 150]), row(['d', 100], ['e', 100])]);
    await enter();
    await press('ArrowRight');
    await press('ArrowDown');
    expect(at()).toBe('c');
    await press('ArrowDown');
    expect(at()).toBe('e');
  });

  it('keeps the focus on a photo that moved to another row', async () => {
    const { at, set, enter, press } = await setup();
    await enter();
    await press('ArrowDown');
    expect(at()).toBe('c');
    await set([row(['a', 50], ['b', 50], ['c', 50]), row(['d', 100], ['e', 100])]);
    expect(at()).toBe('c');
  });

  it('goes to the next photo when the focused one is gone, and to the previous one at the end', async () => {
    const { at, set, enter, press } = await setup();
    await enter();
    await press('ArrowRight');
    expect(at()).toBe('b');
    // `c` went with it.
    await set([row(['a', 100], ['d', 100]), row(['e', 100])]);
    expect(at()).toBe('d');
    await press('ArrowRight');
    expect(at()).toBe('e');
    await set([row(['a', 100], ['d', 100])]);
    expect(at()).toBe('d');
  });

  it('takes no focus when it was elsewhere', async () => {
    const { outside, set, enter } = await setup();
    await enter();
    outside.focus();
    await set([row(['b', 100], ['c', 100])]);
    expect(document.activeElement).toBe(outside);
  });

  it('scrolls just enough to show the whole tile under the heading', async () => {
    const { enter, press } = await setup();
    await enter();
    expect(window.scrollBy).not.toHaveBeenCalled();
    await press('ArrowDown');
    expect(scrollY).toBe(0);
    await press('ArrowDown');
    // The third row ends at 360 in a window of 300.
    expect(scrollY).toBe(60);
    await press('ArrowUp');
    expect(scrollY).toBe(60);
    await press('ArrowUp');
    // The first row begins at 60 on the page; the heading ends at 50.
    expect(scrollY).toBe(10);
  });

  it('asks for more at photos not loaded yet, and stays', async () => {
    const { page, at, set, enter, press } = await setup();
    await set([row(['a', 100], ['b', 100]), null]);
    await enter();
    await press('ArrowDown');
    expect(page.more.mock.calls).toEqual([['ArrowDown']]);
    expect(at()).toBe('a');
  });
});

describe('pageKey', () => {
  afterEach(() => document.body.replaceChildren());

  function key(name: string, on: Element = document.body, o: KeyboardEventInit = {}) {
    let answer: ReturnType<typeof pageKey> = null;
    const listen = (event: KeyboardEvent) => (answer = pageKey(event));
    document.addEventListener('keydown', listen);
    on.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...o }),
    );
    document.removeEventListener('keydown', listen);
    return answer;
  }

  it.each([
    ['Delete', 'delete'],
    ['Backspace', 'delete'],
    ['Escape', 'escape'],
    ['a', null],
  ])('%s is %s', (name, expected) => {
    expect(key(name)).toBe(expected);
  });

  it('leaves alone fields, overlays, held keys and handled events', () => {
    document.body.innerHTML = `
      <input /><textarea></textarea><div contenteditable="true"></div>
      <div class="cdk-overlay-container"><button></button></div>`;
    for (const on of document.body.querySelectorAll('input, textarea, [contenteditable], button')) {
      expect(key('Delete', on)).toBeNull();
    }
    expect(key('Escape', document.body, { ctrlKey: true })).toBeNull();
    expect(key('Delete', document.body, { metaKey: true })).toBeNull();
    expect(key('Escape', document.body, { repeat: true })).toBeNull();
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handled.preventDefault();
    expect(pageKey(handled)).toBeNull();
  });

  it('leaves the page alone behind an open dialog or menu, wherever the focus is', () => {
    document.body.innerHTML =
      '<div class="cdk-overlay-container"><div class="cdk-overlay-backdrop"></div></div>';
    expect(key('Delete')).toBeNull();
    expect(key('Escape')).toBeNull();
  });
});
