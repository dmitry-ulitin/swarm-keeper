import {
  DestroyRef,
  type ElementRef,
  Injector,
  type Signal,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';

export interface KeyRow {
  tiles: readonly { id: string; width: number }[];
}
/** Rows in reading order; null stands for photos not loaded yet. */
export type KeyRows = readonly (KeyRow | null)[];
export type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const isArrow = (key: string): key is Arrow => /^Arrow(Left|Right|Up|Down)$/.test(key);

/**
 * The tile next to `id`. Up and Down go to the one nearest to `column`, in px from the row's
 * start (the tile's own middle when null). 'gap': what is there is not loaded yet.
 */
export function neighbour(
  rows: KeyRows,
  id: string,
  arrow: Arrow,
  gap: number,
  column: number | null,
): { id: string; column: number } | 'gap' | null {
  const at = rows.findIndex((row) => row?.tiles.some((tile) => tile.id === id));
  const row = rows[at];
  if (!row) return null;
  const places = (of: KeyRow) => {
    let start = 0;
    return of.tiles.map((tile) => {
      const place = { id: tile.id, start, end: start + tile.width };
      start = place.end + gap;
      return place;
    });
  };
  const middle = (place: { start: number; end: number }) => (place.start + place.end) / 2;
  const here = places(row);
  const index = here.findIndex((place) => place.id === id);
  const ahead = arrow === 'ArrowRight' || arrow === 'ArrowDown';
  const sideways = arrow === 'ArrowLeft' || arrow === 'ArrowRight';
  if (sideways) {
    const beside = here[index + (ahead ? 1 : -1)];
    if (beside) return { id: beside.id, column: middle(beside) };
  }
  const other = rows[at + (ahead ? 1 : -1)];
  if (other === undefined) return null;
  if (other === null) return 'gap';
  const there = places(other);
  if (sideways) {
    const end = ahead ? there[0]! : there.at(-1)!;
    return { id: end.id, column: middle(end) };
  }
  const x = column ?? middle(here[index]!);
  const away = (place: { start: number; end: number }) =>
    Math.max(place.start - x, x - place.end, 0);
  const nearest = there.reduce((best, place) => (away(place) < away(best) ? place : best));
  return { id: nearest.id, column: x };
}

export interface KeyPage {
  /** Holds the tiles, `[data-id]` each; takes Tab for them. */
  canvas: Signal<ElementRef<HTMLElement> | undefined>;
  rows: Signal<KeyRows>;
  gap: number;
  /** The part of a tile that takes the focus; the tile itself by default. */
  focusable?: (tile: HTMLElement) => HTMLElement | null;
  canSelect: () => boolean;
  toggle: (id: string) => void;
  /** Shift+arrow: from where Shift was pressed to the new tile; `fresh` on the first step. */
  stretch: (from: string, to: string, fresh: boolean) => void;
  open?: (id: string) => void;
  /** F, whatever the keyboard's layout. */
  star?: (id: string) => void;
  /** The lower edge of the sticky heading in the window, in px. */
  edge: () => number;
  /** Brings a tile that may not be rendered to the screen; by default the window scrolls to it. */
  show?: (id: string) => void;
  /** The arrow ran into photos not loaded yet. */
  more: (arrow: Arrow) => void;
}

/**
 * The keyboard on a page of tiles: they are one tab stop, and the arrows move between them. While
 * the focus is elsewhere the canvas is the stop and hands the focus to a tile. The focus stays on
 * its photo when the tiles are laid out anew. Create it in an injection context.
 */
export class TileKeys {
  private readonly within = signal(false);
  private readonly last = signal<string | null>(null);
  /** The focus is on a tile, or on another control of the canvas. */
  readonly inside = this.within.asReadonly();
  /** The tile that has, or had last, the focus. */
  readonly current = this.last.asReadonly();

  private readonly injector = inject(Injector);
  /** The px that Up and Down keep to, until the focus moves otherwise. */
  private column: number | null = null;
  /** Where Shift was pressed. */
  private from: string | null = null;
  /** The tile about to get the focus once it is rendered: keys pressed meanwhile count from it. */
  private pending: string | null = null;
  private pointer = false;

  constructor(private readonly page: KeyPage) {
    effect((onCleanup) => {
      const canvas = page.canvas()?.nativeElement;
      if (!canvas) return;
      const events = new AbortController();
      const on = <K extends keyof HTMLElementEventMap>(
        name: K,
        listener: (event: HTMLElementEventMap[K]) => void,
      ) => canvas.addEventListener(name, listener, { signal: events.signal });
      on('pointerdown', () => (this.pointer = true));
      on('pointerup', () => (this.pointer = false));
      on('pointercancel', () => (this.pointer = false));
      on('focusin', (event) => this.focused(event, canvas));
      on('focusout', (event) => {
        if (event.relatedTarget instanceof Node && canvas.contains(event.relatedTarget)) return;
        this.within.set(false);
        this.from = null;
      });
      on('keydown', (event) => this.key(event, canvas));
      on('keyup', (event) => {
        if (event.key === 'Shift') this.from = null;
      });
      onCleanup(() => events.abort());
    });
    this.keepFocus();
    inject(DestroyRef).onDestroy(() => (this.pending = null));
  }

  /** The `tabindex` of the canvas. */
  canvasTab(): 0 | -1 {
    return this.within() ? -1 : 0;
  }

  /** The `tabindex` of a tile's focusable part. */
  tileTab(id: string): 0 | -1 {
    return this.within() && this.last() === id ? 0 : -1;
  }

  /** Brings a tile to the screen and puts the focus on it. */
  focus(id: string): void {
    this.last.set(id);
    if (this.page.show) this.page.show(id);
    if (this.take(id)) return;
    this.pending = id;
    afterNextRender(
      () => {
        if (this.pending === id) this.take(id);
      },
      { injector: this.injector },
    );
  }

  private take(id: string): boolean {
    const tile = this.tile(id);
    if (!tile) return false;
    this.pending = null;
    if (!this.page.show) this.scrollTo(tile);
    this.target(tile)?.focus({ preventScroll: true });
    return true;
  }

  private tile(id: string): HTMLElement | null {
    const canvas = this.page.canvas()?.nativeElement;
    return canvas?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;
  }

  private target(tile: HTMLElement): HTMLElement | null {
    return this.page.focusable ? this.page.focusable(tile) : tile;
  }

  private scrollTo(tile: HTMLElement): void {
    const { top, bottom } = tile.getBoundingClientRect();
    const above = top - this.page.edge();
    const by = above < 0 ? above : Math.min(Math.max(bottom - window.innerHeight, 0), above);
    if (by !== 0) window.scrollBy({ top: by, behavior: 'instant' });
  }

  private focused(event: FocusEvent, canvas: HTMLElement): void {
    if (event.target === canvas) {
      if (!this.pointer) this.enter(canvas);
      return;
    }
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset['id'];
    if (id && id !== this.last()) {
      this.last.set(id);
      this.column = null;
    }
    this.within.set(true);
  }

  /** The tile left last if it is on the screen, else the first one there. */
  private enter(canvas: HTMLElement): void {
    const edge = this.page.edge();
    const last = this.last();
    const left = last === null ? null : this.tile(last);
    if (last !== null && left) {
      const { top, bottom } = left.getBoundingClientRect();
      if (bottom >= edge && top <= window.innerHeight) return this.focus(last);
    }
    const tiles = Array.from(canvas.querySelectorAll<HTMLElement>('[data-id]'));
    const first = tiles.find((tile) => tile.getBoundingClientRect().top >= edge) ?? tiles.at(-1);
    if (first) this.focus(first.dataset['id']!);
  }

  private key(event: KeyboardEvent, canvas: HTMLElement): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target === canvas) {
      // A click on the empty canvas left the focus here.
      if (!isArrow(event.key) && (event.key !== 'Tab' || event.shiftKey)) return;
      event.preventDefault();
      this.enter(canvas);
      return;
    }
    const tile = target.closest<HTMLElement>('[data-id]');
    if (!tile) return;
    const id = this.pending ?? tile.dataset['id']!;
    if (isArrow(event.key)) {
      event.preventDefault();
      this.move(id, event.key, event.shiftKey);
      return;
    }
    if (event.code === 'KeyF' && this.page.star) {
      event.preventDefault();
      if (!event.repeat) this.page.star(id);
      return;
    }
    // A button does its own Space and Enter.
    if (target !== tile) return;
    if (event.key === ' ') {
      event.preventDefault();
      if (!event.repeat && this.page.canSelect()) this.page.toggle(id);
    } else if (event.key === 'Enter' && !event.shiftKey && this.page.open) {
      event.preventDefault();
      if (!event.repeat) this.page.open(id);
    }
  }

  private move(id: string, arrow: Arrow, shift: boolean): void {
    if (!shift) this.from = null;
    const sideways = arrow === 'ArrowLeft' || arrow === 'ArrowRight';
    const next = neighbour(this.page.rows(), id, arrow, this.page.gap, this.column);
    if (next === null) return;
    if (next === 'gap') {
      this.page.more(arrow);
      return;
    }
    if (shift && this.page.canSelect()) {
      const fresh = this.from === null;
      this.from ??= id;
      this.page.stretch(this.from, next.id, fresh);
    }
    this.column = sideways ? null : next.column;
    this.focus(next.id);
  }

  /** A tile laid out anew is a new element, and the browser drops the focus of the old one. */
  private keepFocus(): void {
    let before: KeyRows = [];
    // A component's effects run before its template is updated: the old tile still has the focus.
    effect(() => {
      const rows = this.page.rows();
      const old = before;
      before = rows;
      const held = untracked(() => this.holder());
      if (held === null) return;
      afterNextRender(
        () => {
          const active = document.activeElement;
          if (active && active !== document.body) return;
          const tile = this.tile(held);
          if (tile) this.target(tile)?.focus({ preventScroll: true });
          else {
            const next = nextOf(old, held, rows);
            if (next !== null) this.focus(next);
          }
        },
        { injector: this.injector },
      );
    });
  }

  /** The tile with the focus now, or null. */
  private holder(): string | null {
    const canvas = this.page.canvas()?.nativeElement;
    const active = document.activeElement;
    if (!canvas || !active || !canvas.contains(active)) return null;
    return active.closest<HTMLElement>('[data-id]')?.dataset['id'] ?? null;
  }
}

const idsOf = (rows: KeyRows) => rows.flatMap((row) => row?.tiles.map((tile) => tile.id) ?? []);

/** `id` itself, else the next photo after it that is still there, else the nearest before it. */
function nextOf(before: KeyRows, id: string, after: KeyRows): string | null {
  const left = new Set(idsOf(after));
  if (left.has(id)) return id;
  const order = idsOf(before);
  const at = order.indexOf(id);
  if (at < 0) return null;
  const there = (other: string) => left.has(other);
  return order.slice(at).find(there) ?? order.slice(0, at).findLast(there) ?? null;
}

const FIELDS = 'input, textarea, select, [contenteditable="true"], .cdk-overlay-container';

/**
 * Delete or Escape meant for the page itself; null for other keys, and when the key belongs to a
 * field, a dialog or a menu, is held down, or was handled already. Backspace is the Delete key of
 * a Mac.
 */
export function pageKey(event: KeyboardEvent): 'delete' | 'escape' | null {
  if (event.defaultPrevented || event.repeat) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.target instanceof Element && event.target.closest(FIELDS)) return null;
  if (document.querySelector('.cdk-overlay-container .cdk-overlay-backdrop')) return null;
  if (event.key === 'Escape') return 'escape';
  return event.key === 'Delete' || event.key === 'Backspace' ? 'delete' : null;
}
