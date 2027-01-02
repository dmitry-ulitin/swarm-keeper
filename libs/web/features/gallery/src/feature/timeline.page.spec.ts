import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import type {
  FilterQuery,
  MonthView,
  Person,
  TagList,
  TimelineFilter,
  TimelineItem,
} from '../data-access';
import {
  AppearanceService,
  AuthService,
  DownloadHub,
  type Gathered,
  PeopleApi,
  TagsApi,
  UploadHub,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { ActionSnackBar, TileSizeService, provideIcons } from '@swarm-keeper/web-ui';
import { EMPTY, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FavoriteMarks, MapApi, NO_FILTER, TimelineApi, TimelineStore } from '../data-access';
import { ConfirmTrashDialog } from '../ui';
import { FEATURE, FakeHider, UI, aPerson, fileLoader, literalText, tile } from './testing';
import { LONG_PRESS_MS, TimelinePage } from './timeline.page';
import { AddToAlbum } from './add-to-album';
import { HidePhotos } from './hide-photos';
import { PhotoPlacing } from './photo-placing';
import { PhotoTagging } from './photo-tagging';

/** The months of `items`, all loaded, with other counts or states where `months` gives them. */
function monthsOf(items: TimelineItem[], months: Partial<MonthView>[]): MonthView[] {
  const names = new Set([
    ...items.map((i) => i.sortAt.slice(0, 7)),
    ...months.map((m) => m.month!),
  ]);
  return [...names]
    .sort()
    .reverse()
    .map((month) => {
      const own = items.filter((item) => item.sortAt.startsWith(month));
      const videos = own.filter((item) => item.kind === 'video').length;
      return {
        month,
        photos: own.length - videos,
        videos,
        ratio: own.length * 1.5,
        items: own,
        status: 'ready',
        cursor: null,
        stale: false,
        ...months.find((m) => m.month === month),
      };
    });
}

function fakeStore(items: TimelineItem[], given: Partial<MonthView>[]) {
  const list = signal(items);
  const states = signal(given);
  const revealing = signal<{ id: string; month: string } | null>(null);
  const selected = signal<ReadonlySet<string>>(new Set());
  return {
    selected,
    selectedCount: computed(() => selected().size),
    canDeleteSelection: computed(
      () =>
        selected().size > 0 &&
        list()
          .filter((item) => selected().has(item.id))
          .every((item) => item.canDelete),
    ),
    toggle: vi.fn((id: string) => {
      const next = new Set(selected());
      if (!next.delete(id)) next.add(id);
      selected.set(next);
    }),
    clearSelection: vi.fn(() => selected.set(new Set())),
    gathering: signal(false),
    pickedByMonth: computed(() => {
      const counts = new Map<string, number>();
      for (const item of list().filter((other) => selected().has(other.id))) {
        const month = item.sortAt.slice(0, 7);
        counts.set(month, (counts.get(month) ?? 0) + 1);
      }
      return counts;
    }),
    selectTo: vi.fn<(id: string) => Promise<Gathered>>(async () => 'done'),
    toggleMonth: vi.fn<(month: string) => Promise<Gathered>>(async () => 'done'),
    stretch: vi.fn<(from: string, to: string, fresh: boolean) => void>(),
    stopGathering: vi.fn(),
    deleteSelected: vi.fn(async () => {
      const ids = [...selected()];
      list.set(list().filter((item) => !ids.includes(item.id)));
      selected.set(new Set());
      return ids;
    }),
    restore: vi.fn<(ids: readonly string[]) => Promise<void>>(async () => undefined),
    selectionVisibility: computed(() => {
      const chosen = list().filter((item) => selected().has(item.id));
      return {
        canChange: chosen.length > 0 && chosen.every((item) => item.canChangeVisibility),
        anyPrivate: chosen.some((item) => item.visibility === 'private'),
        anyFamily: chosen.some((item) => item.visibility === 'family'),
      };
    }),
    setVisibility: vi.fn<
      (
        ids: readonly string[],
        visibility: 'private' | 'family',
        leaveAlbums?: boolean,
      ) => Promise<string[]>
    >(async (ids) => [...ids]),
    patchVisibility: vi.fn(),
    canMakeDocumentSelection: computed(
      () =>
        selected().size > 0 &&
        list()
          .filter((item) => selected().has(item.id))
          .every((item) => item.kind === 'photo' && item.canChangeVisibility),
    ),
    makeDocuments: vi.fn(async () => {
      const ids = [...selected()];
      list.set(list().filter((item) => !ids.includes(item.id)));
      selected.set(new Set());
      return ids;
    }),
    undoDocuments: vi.fn<(ids: readonly string[]) => Promise<void>>(async () => undefined),
    canJoinSelection: computed(() => selected().size > 1),
    joinSelection: vi.fn(async () => {
      const ids = [...selected()];
      list.set(list().filter((item) => !ids.includes(item.id)));
      selected.set(new Set());
      return 'doc';
    }),
    undoJoin: vi.fn<(id: string) => Promise<void>>(async () => undefined),
    selectedItems: computed(() => list().filter((item) => selected().has(item.id))),
    allFavoriteSelection: computed(() => {
      const chosen = list().filter((item) => selected().has(item.id));
      return chosen.length > 0 && chosen.every((item) => item.favorite);
    }),
    starSelected: vi.fn<(favorite: boolean) => Promise<string[]>>(async () => [...selected()]),
    unselect: vi.fn((ids: readonly string[]) =>
      selected.set(new Set([...selected()].filter((id) => !ids.includes(id)))),
    ),
    query: signal<FilterQuery>({}),
    items: list,
    states,
    months: computed(() => monthsOf(list(), states())),
    loaded: signal(true),
    error: signal(false),
    revealing,
    revealed: vi.fn(() => revealing.set(null)),
    want: vi.fn<(months: readonly string[]) => void>(),
    retry: vi.fn<(month: string) => void>(),
    load: vi.fn(async () => undefined),
    apply: vi.fn<(filter: TimelineFilter) => void>(),
  };
}

function fakeAuth(
  permissions: string[],
  family: string | null = 'Ивановы',
  personal: () => boolean = () => false,
) {
  return {
    activeFamily: () => (family ? { id: 'f1', name: family, role: 'member' } : null),
    permissions: () => permissions,
    personal,
  };
}

const ITEMS = [
  tile('a', '2024-03-02T10:00:00.000'),
  tile('b', '2024-03-01T10:00:00.000', { kind: 'video', durationMs: 5000 }),
  tile('c', '2023-12-24T10:00:00.000'),
];
/** The same, brought by somebody else. */
const OTHERS = ITEMS.map((item) => ({ ...item, canChangeVisibility: false }));
const MONTHS = [
  { month: '2024-03', photos: 214, videos: 3 },
  { month: '2023-12', photos: 1, videos: 0 },
];

@Component({ template: '' })
class Viewer {}

async function render(
  o: {
    items?: TimelineItem[];
    months?: Partial<MonthView>[];
    permissions?: string[];
    lang?: 'en' | 'ru';
    family?: string | null;
    /** What the move-to-trash confirmation answers. */
    confirm?: boolean;
    add?: { run: ReturnType<typeof vi.fn> };
    /** The ids done with, once Tags has asked. */
    tagging?: (ids: readonly string[]) => Promise<string[]>;
    placing?: (ids: readonly string[]) => Promise<string[]>;
    /** Which action of a two-action snack is taken (its index), if any. */
    choose?: number;
    /** The summary is still on its way. */
    loading?: boolean;
    /** The address, with the filter. */
    url?: string;
    /** Nobody else is in the family. */
    personal?: () => boolean;
    /** The family's people. */
    people?: () => Promise<{ people: Person[] }>;
    /** The tags in use. */
    tags?: () => Promise<TagList>;
    /** How many photos have a place. */
    placed?: number;
    hider?: FakeHider;
  } = {},
) {
  const store = fakeStore(o.items ?? ITEMS, o.months ?? MONTHS);
  store.loaded.set(!o.loading);
  // An action that is offered is taken at once.
  const snack = vi.fn((_text: string, action?: string) => ({
    onAction: () => (action ? of(undefined) : EMPTY),
    dismiss: vi.fn(),
  }));
  const marks = vi.fn<(ids: readonly string[], favorite: boolean) => Promise<string[]>>(
    async (ids) => [...ids],
  );
  const tags = vi.fn(o.tags ?? (async () => ({ tags: [] })));
  const people = vi.fn(o.people ?? (async () => ({ people: [] })));
  const map = vi.fn(async () => ({ placed: o.placed ?? 0, unplaced: 1, bounds: null }));
  const actions = vi.fn(() => (o.choose === undefined ? EMPTY : of(o.choose)));
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.confirm ?? true) }));
  const hider = o.hider ?? new FakeHider();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([
        { path: '', pathMatch: 'full', children: [] },
        { path: 'photos/:id', component: Viewer },
      ]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      {
        provide: AuthService,
        useValue: fakeAuth(
          o.permissions ?? ['asset:read', 'asset:create', 'asset:delete'],
          o.family === undefined ? 'Ивановы' : o.family,
          o.personal,
        ),
      },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: FavoriteMarks, useValue: { set: marks } },
      { provide: PeopleApi, useValue: { list: people } },
      { provide: MapApi, useValue: { summary: map } },
      { provide: TagsApi, useValue: { list: tags } },
      { provide: ActionSnackBar, useValue: { open: actions } },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: PhotoTagging, useValue: { selection: o.tagging ?? (async () => []) } },
      { provide: PhotoPlacing, useValue: { open: o.placing ?? (async () => []) } },
      { provide: AddToAlbum, useValue: o.add ?? { run: vi.fn(async () => null) } },
      { provide: HidePhotos, useValue: hider },
    ],
  });
  TestBed.overrideComponent(TimelinePage, {
    set: { providers: [{ provide: TimelineStore, useValue: store }] },
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  if (o.url) await TestBed.inject(Router).navigateByUrl(o.url);
  const fixture = TestBed.createComponent(TimelinePage);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const router = TestBed.inject(Router);
  return {
    el: fixture.nativeElement as HTMLElement,
    store,
    snack,
    marks,
    people,
    map,
    tags,
    actions,
    dialog,
    hider,
    fixture,
    router,
  };
}

const many = (month: string, count: number) =>
  Array.from({ length: count }, (_, i) => tile(`${month}-${i}`, `${month}-02T10:00:00.000`));
const idle = (month: string, photos: number): Partial<MonthView> => ({
  month,
  photos,
  ratio: photos * 1.5,
  status: 'idle',
});

let scrollY = 0;

/** The window scrolls, though jsdom lays nothing out. */
function mockScroll(): void {
  scrollY = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
  vi.spyOn(window, 'scrollBy').mockImplementation(((options: ScrollToOptions) => {
    scrollY = Math.max(scrollY + options.top!, 0);
    window.dispatchEvent(new Event('scroll'));
  }) as typeof window.scrollBy);
}

/** A page in the document that scrolls: use with `mockScroll`. */
async function long(
  items: TimelineItem[],
  months: Partial<MonthView>[],
  o: Parameters<typeof render>[0] = {},
) {
  const page = await render({ items, months, ...o });
  document.body.append(page.el);
  const canvas = page.el.querySelector<HTMLElement>('[data-test="canvas"]')!;
  vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(
    () => ({ top: -scrollY }) as DOMRect,
  );
  const reveal = async (id: string, month: string) => {
    page.store.revealing.set({ id, month });
    await page.fixture.whenStable();
  };
  const focused = () => (document.activeElement as HTMLElement).dataset['id'];
  /** Where the focused tile's row is on the screen. */
  const rowTop = () => {
    const row = document.activeElement!.closest<HTMLElement>('.row')!;
    const month = row.closest<HTMLElement>('[data-test="month"]')!;
    return (
      parseFloat(month.style.insetBlockStart) + parseFloat(row.style.insetBlockStart) - scrollY
    );
  };
  return { ...page, reveal, focused, rowTop };
}

/** There, keeping its place, but out of sight and out of reach. */
const hidden = (part: Element | null) => getComputedStyle(part!).visibility === 'hidden';

describe('TimelinePage', () => {
  afterEach(() => localStorage.clear());

  it('shows its title, month headings with counts from the summary in the active locale', async () => {
    const { el, store } = await render();
    expect(store.apply).toHaveBeenCalledWith(NO_FILTER);
    expect(el.querySelector('h1')?.textContent).toBe('Photos');
    expect(el.textContent).not.toContain('Ивановы');
    const months = Array.from(el.querySelectorAll('[data-test="month"]'));
    expect(months.map((m) => m.querySelector('.name')?.textContent?.trim())).toEqual([
      'March 2024',
      'December 2023',
    ]);
    expect(
      Array.from(months[0]!.querySelectorAll('.count')).map((c) => c.textContent?.trim()),
    ).toEqual(['214 photos', '3 videos']);
    expect(el.querySelectorAll('[data-test="photo-tile"]')).toHaveLength(3);
    TestBed.resetTestingModule();
    const ru = await render({ lang: 'ru' });
    const ruMonths = Array.from(ru.el.querySelectorAll('[data-test="month"]'));
    expect(ruMonths[0]!.querySelector('.name')?.textContent?.trim()).toBe('Март 2024');
    expect(ruMonths[1]!.querySelector('.count')?.textContent?.trim()).toBe('1 фото');
  });

  it('rows are as tall as the chosen tile size, whatever the interface size', async () => {
    const { el, fixture } = await render({ items: [ITEMS[0]!], months: [] });
    const row = () => el.querySelector<HTMLElement>('.row')?.style.blockSize;
    expect(row()).toBe('200px');
    TestBed.inject(AppearanceService).setUiSize('large');
    await fixture.whenStable();
    expect(row()).toBe('200px');
    el.querySelector<HTMLElement>('[data-test="tiles-large"] button')!.click();
    await fixture.whenStable();
    expect(row()).toBe('300px');
    // Tall tiles take the sharper thumb.
    expect(el.querySelector('img')?.getAttribute('src')).toContain('size=512');
  });

  it('offers no tile size without tiles or while selecting', async () => {
    const { el, store, fixture } = await render();
    expect(el.querySelector('[data-test="tile-size"]')).not.toBeNull();
    store.toggle('a');
    await fixture.whenStable();
    expect(hidden(el.querySelector('[data-test="tile-size"]'))).toBe(true);
    TestBed.resetTestingModule();
    const empty = await render({ items: [], months: [] });
    expect(empty.el.querySelector('[data-test="tile-size"]')).toBeNull();
  });

  it('is empty only once the summary says there is nothing', async () => {
    const { el, store, fixture } = await render({ items: [], months: [], loading: true });
    expect(el.querySelector('[data-test="timeline-empty"]')).toBeNull();
    store.loaded.set(true);
    await fixture.whenStable();
    expect(el.querySelector('[data-test="timeline-empty"]')).not.toBeNull();
    // With no photos there is nothing for Tab to stop at.
    expect(el.querySelector<HTMLElement>('[data-test="canvas"]')!.tabIndex).toBe(-1);
    store.states.set([{ month: '2024-03', status: 'idle', photos: 5, ratio: 5 }]);
    await fixture.whenStable();
    expect(el.querySelector('[data-test="timeline-empty"]')).toBeNull();
  });

  describe('ranges and months', () => {
    /** Two whole months: a, b and c. */
    const whole = (o: Parameters<typeof render>[0] = {}) => render({ months: [], ...o });
    const link = (el: HTMLElement, id: string) =>
      el.querySelector<HTMLElement>(`[data-test="photo-link"][data-id="${id}"]`)!;
    const mouse = (on: HTMLElement, type: string, o: MouseEventInit = {}) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...o });
      on.dispatchEvent(event);
      return event;
    };
    const rings = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLElement>('sk-month-heading [data-test="group-ring"]'));

    it('Shift+click selects to the photo, on the tile and on its ring, and never opens it', async () => {
      const { el, store, router } = await whole();
      const go = vi.spyOn(router, 'navigateByUrl');
      expect(mouse(link(el, 'c'), 'click', { shiftKey: true }).defaultPrevented).toBe(true);
      const ring = link(el, 'b').querySelector<HTMLElement>('[data-test="tile-check"]')!;
      expect(mouse(ring, 'click', { shiftKey: true }).defaultPrevented).toBe(true);
      expect(store.selectTo.mock.calls).toEqual([['c'], ['b']]);
      expect(store.toggle).not.toHaveBeenCalled();
      expect(go).not.toHaveBeenCalled();
    });

    it('a slow Shift+click is no long press: it still selects to the photo', async () => {
      const { el, store } = await whole();
      vi.useFakeTimers();
      try {
        for (const key of ['shiftKey', 'ctrlKey', 'metaKey']) {
          link(el, 'c').dispatchEvent(
            Object.assign(new Event('pointerdown', { bubbles: true }), { button: 0, [key]: true }),
          );
          vi.advanceTimersByTime(LONG_PRESS_MS * 2);
        }
      } finally {
        vi.useRealTimers();
      }
      expect(store.toggle).not.toHaveBeenCalled();
      mouse(link(el, 'c'), 'click', { shiftKey: true });
      expect(store.selectTo.mock.calls).toEqual([['c']]);
    });

    it('Shift+mousedown marks no text', async () => {
      const { el } = await whole();
      expect(mouse(link(el, 'a'), 'mousedown', { shiftKey: true }).defaultPrevented).toBe(true);
      expect(mouse(link(el, 'a'), 'mousedown').defaultPrevented).toBe(false);
    });

    it('Ctrl+click and Cmd+click are left to the browser, also while selecting', async () => {
      const { el, store, fixture } = await whole();
      // jsdom cannot open tabs: what matters is that the page takes no part.
      el.addEventListener('click', (event) => event.preventDefault());
      mouse(link(el, 'a'), 'click', { ctrlKey: true });
      store.selected.set(new Set(['b']));
      await fixture.whenStable();
      mouse(link(el, 'a'), 'click', { metaKey: true });
      expect(store.toggle).not.toHaveBeenCalled();
      expect(store.selectTo).not.toHaveBeenCalled();
    });

    it("the month's ring selects the month and shows none, some and all", async () => {
      const { el, store, fixture } = await whole();
      const states = () => rings(el).map((ring) => ring.getAttribute('aria-pressed'));
      expect(states()).toEqual(['false', 'false']);
      expect(rings(el)[0]!.getAttribute('aria-label')).toBe('Select March 2024');
      rings(el)[0]!.click();
      expect(store.toggleMonth.mock.calls).toEqual([['2024-03']]);
      store.selected.set(new Set(['a', 'c']));
      await fixture.whenStable();
      expect(states()).toEqual(['mixed', 'true']);
      // All that is loaded, but not all there is.
      store.states.set([{ month: '2023-12', status: 'idle', photos: 1, videos: 0 }]);
      await fixture.whenStable();
      expect(states()).toEqual(['mixed', 'mixed']);
    });

    it('without asset:read there are no rings, and Shift+click selects nothing', async () => {
      const { el, store } = await whole({ permissions: [] });
      expect(rings(el)).toEqual([]);
      el.addEventListener('click', (event) => event.preventDefault());
      mouse(link(el, 'a'), 'click', { shiftKey: true });
      expect(store.selectTo).not.toHaveBeenCalled();
    });

    it('the bar shows while gathering with nothing selected, and Cancel stops it', async () => {
      const { el, store, fixture } = await whole();
      expect(el.querySelector('[data-test="selection-bar"]')).toBeNull();
      store.gathering.set(true);
      await fixture.whenStable();
      el.querySelector<HTMLElement>('[data-test="selection-stop"]')!.click();
      expect(store.stopGathering).toHaveBeenCalledTimes(1);
    });

    it('a failed range or month says so, a cancelled one does not', async () => {
      const { el, store, snack } = await whole();
      store.selectTo.mockResolvedValueOnce('cancelled');
      mouse(link(el, 'c'), 'click', { shiftKey: true });
      await Promise.resolve();
      expect(snack).not.toHaveBeenCalled();
      store.selectTo.mockResolvedValueOnce('failed');
      mouse(link(el, 'c'), 'click', { shiftKey: true });
      store.toggleMonth.mockResolvedValueOnce('failed');
      rings(el)[0]!.click();
      await vi.waitFor(() => expect(snack).toHaveBeenCalledTimes(2));
      expect(snack).toHaveBeenCalledWith(
        'Could not load all the photos. The selection has not changed',
        undefined,
        expect.anything(),
      );
    });
  });

  describe('a long archive', () => {
    it('renders only the rows near the screen', async () => {
      const { el } = await render({ items: many('2024-03', 2000), months: [] });
      const tiles = el.querySelectorAll('[data-test="photo-tile"]').length;
      expect(tiles).toBeGreaterThan(10);
      expect(tiles).toBeLessThan(200);
      const canvas = el.querySelector<HTMLElement>('[data-test="canvas"]')!;
      expect(parseFloat(canvas.style.blockSize)).toBeGreaterThan(50_000);
    });

    it('shows a month that is not loaded with its counts and placeholders', async () => {
      const { el } = await render({ items: [], months: [idle('2024-03', 40)] });
      const month = el.querySelector('[data-test="month"]')!;
      expect(month.querySelector('.name')?.textContent?.trim()).toBe('March 2024');
      expect(month.querySelector('.count')?.textContent?.trim()).toBe('40 photos');
      const rest = month.querySelector<HTMLElement>('[data-test="month-rest"]')!;
      expect(parseFloat(rest.style.blockSize)).toBeGreaterThan(400);
      expect(month.querySelector('[data-test="month-failed"]')).toBeNull();
    });

    it('asks for the months near the screen, those on it first, and again when one is stale', async () => {
      const months = [
        idle('2024-03', 5),
        idle('2024-02', 5),
        idle('2024-01', 5),
        idle('2001-01', 900),
      ];
      const { store, fixture } = await render({
        items: [],
        months: [...months, idle('1999-01', 9)],
      });
      expect(store.want).toHaveBeenCalledExactlyOnceWith([
        '2024-03',
        '2024-02',
        '2024-01',
        '2001-01',
      ]);
      store.states.update((all) =>
        all.map((m) => (m.month === '2024-03' ? { ...m, status: 'ready', stale: true } : m)),
      );
      await fixture.whenStable();
      store.states.update((all) =>
        all.map((m) => (m.month === '2024-03' ? { ...m, stale: false } : m)),
      );
      await fixture.whenStable();
      expect(store.want).toHaveBeenLastCalledWith(['2024-02', '2024-01', '2001-01']);
    });

    it('after a scroll it asks for the months on the screen before their neighbours', async () => {
      const names = ['2024-03', '2024-02', '2024-01', '2001-01'];
      const { el, store, fixture } = await render({
        items: [],
        months: [...names.slice(0, 3).map((name) => idle(name, 5)), idle('2001-01', 900)],
      });
      const rect = vi
        .spyOn(el.querySelector('[data-test="canvas"]')!, 'getBoundingClientRect')
        .mockReturnValue({ top: -1000 } as DOMRect);
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(store.want).toHaveBeenLastCalledWith(['2024-01', '2001-01', '2024-03', '2024-02']);
      rect.mockRestore();
    });

    it('a failed month says so in its place, and Try again asks for it', async () => {
      const { el, store } = await render({
        items: many('2024-02', 3),
        months: [{ ...idle('2024-03', 5), status: 'failed' }],
      });
      const [failed, other] = Array.from(el.querySelectorAll('[data-test="month"]'));
      const message = failed!.querySelector('[data-test="month-failed"]')!;
      expect(message.textContent).toContain('Could not load this month.');
      expect(other!.querySelector('[data-test="month-failed"]')).toBeNull();
      expect(other!.querySelectorAll('[data-test="photo-tile"]')).toHaveLength(3);
      expect(store.want).not.toHaveBeenCalledWith(expect.arrayContaining(['2024-03']));
      message.querySelector<HTMLElement>('[data-test="month-retry"]')!.click();
      expect(store.retry).toHaveBeenCalledWith('2024-03');
    });

    it('a new photo at the very top is on the screen, and nothing scrolls', async () => {
      const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
      try {
        const { el, store, fixture } = await render({ items: many('2024-03', 300), months: [] });
        store.items.update((items) => [tile('new', '2024-04-02T10:00:00.000'), ...items]);
        await fixture.whenStable();
        expect(el.querySelector('a[data-test="photo-link"]')?.getAttribute('data-id')).toBe('new');
        expect(scrollBy).not.toHaveBeenCalled();
      } finally {
        scrollBy.mockRestore();
      }
    });

    it('the tile that holds the focus stays, however far the page scrolls', async () => {
      const { el, fixture } = await render({ items: many('2024-03', 2000), months: [] });
      const first = el.querySelector<HTMLElement>('a[data-test="photo-link"]')!;
      document.body.append(el);
      first.focus();
      await fixture.whenStable();
      const canvas = el.querySelector<HTMLElement>('[data-test="canvas"]')!;
      const rect = vi
        .spyOn(canvas, 'getBoundingClientRect')
        .mockReturnValue({ top: -30_000 } as DOMRect);
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      const shown = () =>
        Array.from(el.querySelectorAll('a[data-test="photo-link"]')).map((a) =>
          a.getAttribute('data-id'),
        );
      expect(shown()[0]).toBe('2024-03-0');
      expect(document.activeElement).toBe(first);
      expect(shown().length).toBeGreaterThan(20);
      first.blur();
      await fixture.whenStable();
      expect(shown()).not.toContain('2024-03-0');
      rect.mockRestore();
    });
  });

  describe('the scale', () => {
    const idle = (month: string, photos: number): Partial<MonthView> => ({
      month,
      photos,
      ratio: photos * 1.5,
      status: 'idle',
    });
    /** Three long months, and a last one far shorter than the screen. */
    const LONG = [
      idle('2024-03', 300),
      idle('2023-07', 300),
      idle('2020-01', 300),
      idle('2004-05', 2),
    ];
    let scrollY = 0;
    let limit = Infinity;

    beforeEach(() => {
      scrollY = 0;
      limit = Infinity;
      vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
      vi.spyOn(window, 'scrollBy').mockImplementation(((options: ScrollToOptions) => {
        scrollY = Math.min(Math.max(scrollY + options.top!, 0), limit);
        window.dispatchEvent(new Event('scroll'));
      }) as typeof window.scrollBy);
    });
    afterEach(() => vi.restoreAllMocks());

    async function long(o: Parameters<typeof render>[0] = {}) {
      const page = await render({ items: [], months: LONG, ...o });
      const canvas = page.el.querySelector<HTMLElement>('[data-test="canvas"]')!;
      vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(
        () => ({ top: -scrollY }) as DOMRect,
      );
      limit = parseFloat(canvas.style.blockSize) - window.innerHeight;
      const scale = () => page.el.querySelector<HTMLElement>('[data-test="timeline-scale"]')!;
      const named = () => scale().getAttribute('aria-valuetext');
      const key = async (name: string) => {
        scale().dispatchEvent(new KeyboardEvent('keydown', { key: name, cancelable: true }));
        await page.fixture.whenStable();
      };
      const pointer = (type: string, y: number) =>
        scale().dispatchEvent(
          Object.assign(new Event(type, { cancelable: true }), { button: 0, clientY: y }),
        );
      const topOf = (month: string) =>
        Array.from(page.el.querySelectorAll<HTMLElement>('[data-test="month"]'))
          .filter((section) => section.textContent!.includes(month))
          .map((section) => parseFloat(section.style.insetBlockStart))[0];
      return { ...page, scale, named, key, pointer, topOf };
    }

    it('shows from two months and two screens up, also while selecting', async () => {
      const { scale, store, fixture } = await long();
      expect(scale()).not.toBeNull();
      store.selected.set(new Set(['x']));
      await fixture.whenStable();
      expect(scale()).not.toBeNull();
      store.selected.set(new Set());
      store.states.set([idle('2024-03', 900)]);
      await fixture.whenStable();
      expect(scale()).toBeNull();
      store.states.set([idle('2024-03', 3), idle('2024-02', 3)]);
      await fixture.whenStable();
      expect(scale()).toBeNull();
    });

    it('a jump goes to the month, and the scale names it', async () => {
      const { named, key, topOf, store } = await long();
      expect(named()).toBe('March 2024');
      await key('ArrowDown');
      expect(named()).toBe('July 2023');
      expect(scrollY).toBeCloseTo(topOf('July 2023')!, 0);
      expect(scrollY).toBeGreaterThan(1000);
      await vi.waitFor(() => expect(store.want).toHaveBeenLastCalledWith(['2023-07', '2024-03']));
    });

    it('a held key loads only the month it stops at', async () => {
      const { scale, store } = await long();
      const loaded = () => store.want.mock.calls.map(([m]) => m).filter((m) => m.length > 0);
      vi.useFakeTimers();
      try {
        store.want.mockClear();
        for (let i = 0; i < 2; i++) {
          scale().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
          await vi.advanceTimersByTimeAsync(60);
        }
        expect(loaded()).toEqual([]);
        await vi.advanceTimersByTimeAsync(150);
        expect(loaded()).toEqual([['2020-01', '2023-07']]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a jump gives up the photo still being looked for', async () => {
      const { key, store, fixture } = await long();
      store.revealing.set({ id: 'x', month: '2020-01' });
      await fixture.whenStable();
      expect(scrollY).toBeGreaterThan(1000);
      await key('Home');
      expect(scrollY).toBe(0);
      expect(store.revealing()).toBeNull();
    });

    it('does not come and go with the room of the scrollbar it replaces', async () => {
      const root = document.documentElement;
      const own = () => root.classList.contains('sk-own-scroll');
      const resized: (() => void)[] = [];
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
      // 15 px of scrollbar beside the page, as on Windows, until the scale takes its place.
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() =>
        own() ? window.innerWidth : window.innerWidth - 15,
      );
      try {
        const { store, fixture } = await long();
        const settle = async () => {
          for (const callback of resized) callback();
          await fixture.whenStable();
        };
        const seen = new Set<boolean>();
        const unsteady: number[] = [];
        // From well under two screens to well over, in steps finer than 15 px of width.
        for (let ratio = 5; ratio < 40; ratio += 0.1) {
          store.states.set(
            ['2024-03', '2024-02', '2024-01'].map((month) => ({ ...idle(month, 10), ratio })),
          );
          await fixture.whenStable();
          await settle();
          const shown = own();
          seen.add(shown);
          await settle();
          if (own() !== shown) unsteady.push(ratio);
        }
        expect(seen.size).toBe(2);
        expect(unsteady).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('follows the page as the person scrolls', async () => {
      const { named, key, fixture } = await long();
      await key('ArrowDown');
      scrollY -= 200;
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(named()).toBe('March 2024');
    });

    it('End names the oldest month though it cannot reach the top, and Up goes on from it', async () => {
      const { named, key } = await long();
      await key('End');
      expect(scrollY).toBe(limit);
      expect(named()).toBe('May 2004');
      await key('ArrowUp');
      expect(named()).toBe('January 2020');
    });

    it('stays at the end while the months above it load and grow', async () => {
      const { el, named, key, store, fixture } = await long();
      await key('End');
      store.states.update((all) =>
        all.map((m) => (m.month === '2020-01' ? { ...m, ratio: m.ratio! * 2 } : m)),
      );
      const canvas = el.querySelector<HTMLElement>('[data-test="canvas"]')!;
      limit = Infinity;
      await fixture.whenStable();
      // Now it can get there, and does.
      const last = Array.from(el.querySelectorAll<HTMLElement>('[data-test="month"]')).at(-1)!;
      expect(last.textContent).toContain('May 2004');
      expect(scrollY).toBeCloseTo(parseFloat(last.style.insetBlockStart), 0);
      expect(scrollY).toBeGreaterThan(parseFloat(canvas.style.blockSize) - window.innerHeight);
      expect(named()).toBe('May 2004');
    });

    it('another filter ends the stay there', async () => {
      const { el, key, store, fixture, router } = await long();
      await key('End');
      await router.navigateByUrl('/?show=mine');
      await fixture.whenStable();
      store.states.update((all) =>
        all.map((m) => (m.month === '2020-01' ? { ...m, ratio: m.ratio! * 2 } : m)),
      );
      limit = Infinity;
      await fixture.whenStable();
      const last = Array.from(el.querySelectorAll<HTMLElement>('[data-test="month"]')).at(-1)!;
      expect(last.textContent).toContain('May 2004');
      expect(scrollY).toBeLessThan(parseFloat(last.style.insetBlockStart) - 1);
    });

    it('another search starts from its newest photo, and so does the archive after it', async () => {
      const { router, fixture } = await long();
      for (const url of ['/?q=дача', '/']) {
        scrollY = 900;
        window.dispatchEvent(new Event('scroll'));
        await fixture.whenStable();
        await router.navigateByUrl(url);
        await fixture.whenStable();
        expect(scrollY).toBe(0);
      }
    });

    it('scrolled to the very bottom, it names the oldest month', async () => {
      const { named, fixture } = await long();
      scrollY = limit;
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(named()).toBe('May 2004');
    });

    it('loads nothing while it is dragged, and what is under it 150 ms after it rests', async () => {
      const { pointer, store } = await long();
      const loaded = () => store.want.mock.calls.map(([m]) => m).filter((m) => m.length > 0);
      vi.useFakeTimers();
      try {
        store.want.mockClear();
        pointer('pointerdown', 100);
        await vi.advanceTimersByTimeAsync(100);
        pointer('pointermove', 600);
        await vi.advanceTimersByTimeAsync(140);
        expect(loaded()).toEqual([]);
        await vi.advanceTimersByTimeAsync(60);
        expect(loaded()).toHaveLength(1);
        expect(loaded()[0]).not.toContain('2024-03');
        store.want.mockClear();
        pointer('pointermove', 10);
        await vi.advanceTimersByTimeAsync(20);
        expect(loaded()).toEqual([]);
        // Let go: no waiting.
        pointer('pointerup', 10);
        await vi.advanceTimersByTimeAsync(20);
        expect(loaded()).toEqual([['2024-03']]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes the place of the browser’s scrollbar, only while it shows', async () => {
      const root = document.documentElement.classList;
      const { store, fixture } = await long();
      expect(root).toContain('sk-own-scroll');
      store.states.set([idle('2024-03', 3)]);
      await fixture.whenStable();
      expect(root).not.toContain('sk-own-scroll');
      store.states.set(LONG);
      await fixture.whenStable();
      expect(root).toContain('sk-own-scroll');
      fixture.destroy();
      expect(root).not.toContain('sk-own-scroll');
    });

    it('is a handle on a phone', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 37.5em)',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        // Angular Material still uses the old names.
        addListener: () => undefined,
        removeListener: () => undefined,
      }));
      try {
        const { el, scale } = await long();
        expect(scale()).toBeNull();
        expect(el.querySelector('[data-test="scale-handle"]')).not.toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('the switch to Years and Months', () => {
    beforeEach(() => mockScroll());
    afterEach(() => vi.restoreAllMocks());

    const months = (el: HTMLElement) => el.querySelector('[data-test="level-months"]');

    it('names the month on the screen', async () => {
      const { el, fixture } = await long([], [idle('2024-03', 300), idle('2021-08', 300)]);
      expect(months(el)?.getAttribute('href')).toBe('/months?at=2024-03');
      scrollY = 20000;
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(months(el)?.getAttribute('href')).toBe('/months?at=2021-08');
      expect(el.querySelector('[data-test="level-all"]')?.getAttribute('aria-current')).toBe(
        'page',
      );
    });

    it('is not there for one month, but stays when a filter leaves one', async () => {
      const one = await render({ items: [ITEMS[0]!], months: [] });
      expect(months(one.el)).toBeNull();
      TestBed.resetTestingModule();
      const { el, store, fixture, router } = await render();
      expect(months(el)).not.toBeNull();
      await router.navigateByUrl('/?favorite=yes');
      store.items.set([ITEMS[0]!]);
      store.states.set([]);
      await fixture.whenStable();
      expect(months(el)).not.toBeNull();
      TestBed.resetTestingModule();
      // The whole archive is not known yet: rather a switch too many.
      const filtered = await render({ items: [ITEMS[0]!], months: [], url: '/?favorite=yes' });
      expect(months(filtered.el)).not.toBeNull();
    });

    it('is there for one month too when something in it has a place, asked once', async () => {
      const { el, store, map, fixture } = await render({
        items: [ITEMS[0]!],
        months: [],
        placed: 1,
      });
      await vi.waitFor(async () => {
        await fixture.whenStable();
        expect(months(el)).not.toBeNull();
      });
      expect(map.mock.calls).toEqual([[]]);
      store.items.set([ITEMS[0]!, { ...ITEMS[0]!, id: 'more' }]);
      await fixture.whenStable();
      expect(map).toHaveBeenCalledOnce();
      TestBed.resetTestingModule();
      // Several months: the switch is there anyway. None: there is nothing to look at.
      const many = await render();
      expect(many.map).not.toHaveBeenCalled();
      TestBed.resetTestingModule();
      const none = await render({ items: [], months: [] });
      expect(none.map).not.toHaveBeenCalled();
    });

    it('gives its place to the selection bar', async () => {
      const { el, store, fixture } = await render();
      expect(hidden(months(el))).toBe(false);
      store.toggle('a');
      await fixture.whenStable();
      expect(hidden(months(el))).toBe(true);
    });
  });

  describe('opening at a place', () => {
    beforeEach(() => mockScroll());
    afterEach(() => vi.restoreAllMocks());

    const YEARS = ['2024-03', '2021-08', '2021-06', '1978-05'];
    const top = (el: HTMLElement, month: string) => {
      const block = Array.from(el.querySelectorAll<HTMLElement>('[data-test="month"]')).find((m) =>
        m.querySelector('.name')?.textContent?.includes(month),
      );
      return block && parseFloat(block.style.insetBlockStart);
    };
    /** The page at `url`; its months become known once the canvas can be measured. */
    const open = async (url: string, o: { loading?: boolean } = {}) => {
      const months = YEARS.map((month) => idle(month, 300));
      const page = await long([], months, { url, loading: true });
      page.store.loaded.set(!o.loading);
      await page.fixture.whenStable();
      return page;
    };

    it('opens at the month in the address', async () => {
      const { el, fixture, store } = await open('/?at=2021-06');
      expect(scrollY).toBeGreaterThan(0);
      expect(scrollY).toBeCloseTo(top(el, 'June 2021')!, 0);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await fixture.whenStable();
      // The newest months were never asked for on the way.
      expect(store.want.mock.calls.flatMap(([months]) => months)).not.toContain('2024-03');
      expect(store.want.mock.lastCall![0][0]).toBe('2021-06');
    });

    it('a year opens at its newest month', async () => {
      const { el } = await open('/?at=2021');
      expect(scrollY).toBeCloseTo(top(el, 'August 2021')!, 0);
    });

    it('opens at the nearest older month when that one is not there', async () => {
      const { el } = await open('/?at=2023-01&favorite=yes');
      expect(scrollY).toBeCloseTo(top(el, 'August 2021')!, 0);
    });

    it('waits for the months to be known, and goes there once', async () => {
      const { el, store, fixture } = await open('/?at=2021-06', { loading: true });
      expect(scrollY).toBe(0);
      store.loaded.set(true);
      await fixture.whenStable();
      expect(scrollY).toBeCloseTo(top(el, 'June 2021')!, 0);
      scrollY = 0;
      window.dispatchEvent(new Event('scroll'));
      store.states.set(YEARS.map((month) => idle(month, 310)));
      await fixture.whenStable();
      expect(scrollY).toBe(0);
    });

    it('stays at the month while the heading above gets its buttons, until the person scrolls', async () => {
      const { el, fixture } = await open('/?at=2021-06');
      const head = el.querySelector<HTMLElement>('.head')!;
      const canvas = el.querySelector<HTMLElement>('[data-test="canvas"]')!;
      const grow = async (height: number) => {
        Object.defineProperty(head, 'offsetHeight', { value: height, configurable: true });
        // The heading pushes the photos down the page.
        vi.mocked(canvas.getBoundingClientRect).mockImplementation(
          () => ({ top: height - scrollY }) as DOMRect,
        );
        window.dispatchEvent(new Event('resize'));
        await fixture.whenStable();
      };
      await grow(40);
      await grow(100);
      expect(scrollY).toBeCloseTo(top(el, 'June 2021')!, 0);
      scrollY += 500;
      window.dispatchEvent(new Event('scroll'));
      const before = scrollY;
      await grow(148);
      // Now it is the photos that stay where they were on the screen.
      expect(scrollY).toBeCloseTo(before + 48, 0);
    });

    it('nonsense opens at the top, and reads what is there', async () => {
      const { store } = await open('/?at=2021-13');
      expect(scrollY).toBe(0);
      expect(store.want.mock.lastCall![0][0]).toBe('2024-03');
    });

    it('a filter that leaves nothing does not stop the next one', async () => {
      const { store, fixture } = await long([], [], { url: '/?at=2021&favorite=yes' });
      store.states.set(YEARS.map((month) => idle(month, 300)));
      await fixture.whenStable();
      expect(scrollY).toBe(0);
      expect(store.want.mock.lastCall![0][0]).toBe('2024-03');
    });

    it('changing the filter drops the place from the address', async () => {
      const { el, fixture, router } = await open('/?at=2021&favorite=yes');
      el.querySelector<HTMLElement>('[data-test="filter-chip-favorite"]')!.click();
      await fixture.whenStable();
      expect(router.url).toBe('/');
    });
  });

  describe('the photo closed in the viewer', () => {
    beforeEach(mockScroll);
    afterEach(() => vi.restoreAllMocks());

    it('only gets the focus when its tile is fully on the screen', async () => {
      const { reveal, focused, store } = await long(many('2024-03', 500), []);
      await reveal('2024-03-2', '2024-03');
      expect(focused()).toBe('2024-03-2');
      expect(scrollY).toBe(0);
      expect(store.revealed).toHaveBeenCalled();
    });

    it('is scrolled to the middle and focused when it is elsewhere', async () => {
      const { reveal, focused, rowTop } = await long(many('2024-03', 500), []);
      await reveal('2024-03-300', '2024-03');
      expect(focused()).toBe('2024-03-300');
      expect(rowTop()).toBeGreaterThan(window.innerHeight / 4);
      expect(rowTop()).toBeLessThan(window.innerHeight / 2);
    });

    it('in a month not loaded: goes to the month, and to the tile once it loads', async () => {
      const { reveal, focused, rowTop, store, fixture } = await long(many('2024-03', 100), [
        idle('2020-01', 200),
      ]);
      await reveal('2020-01-150', '2020-01');
      expect(scrollY).toBeGreaterThan(3000);
      expect(store.want).toHaveBeenLastCalledWith(['2020-01']);
      expect(store.revealed).not.toHaveBeenCalled();
      store.items.update((items) => [...items, ...many('2020-01', 200)]);
      store.states.set([]);
      await fixture.whenStable();
      expect(focused()).toBe('2020-01-150');
      expect(rowTop()).toBeGreaterThan(0);
      expect(rowTop()).toBeLessThan(window.innerHeight);
      expect(store.revealed).toHaveBeenCalled();
    });

    it('is given up when the month fails or no longer holds it', async () => {
      const { reveal, store, fixture } = await long(many('2024-03', 100), [idle('2020-01', 200)]);
      await reveal('2020-01-x', '2020-01');
      store.states.set([{ ...idle('2020-01', 200), status: 'failed' }]);
      await fixture.whenStable();
      expect(store.revealed).toHaveBeenCalledTimes(1);
      const before = scrollY;
      await reveal('2024-03-x', '2024-03');
      expect(store.revealed).toHaveBeenCalledTimes(2);
      await reveal('1999-01-x', '1999-01');
      expect(store.revealed).toHaveBeenCalledTimes(3);
      expect(scrollY).toBe(before);
    });

    it('is given up when the person scrolls first', async () => {
      const { reveal, store, fixture } = await long(many('2024-03', 100), [idle('2020-01', 200)]);
      await reveal('2020-01-150', '2020-01');
      scrollY = 500;
      window.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(store.revealed).toHaveBeenCalled();
      store.items.update((items) => [...items, ...many('2020-01', 200)]);
      store.states.set([]);
      await fixture.whenStable();
      expect(scrollY).toBe(500);
    });

    it('waits for the summary when the viewer was opened from a link', async () => {
      const { reveal, focused, store, fixture } = await long([], []);
      store.loaded.set(false);
      await reveal('2024-03-300', '2024-03');
      expect(store.revealed).not.toHaveBeenCalled();
      store.items.set(many('2024-03', 500));
      store.loaded.set(true);
      await fixture.whenStable();
      expect(focused()).toBe('2024-03-300');
    });
  });

  describe('the keyboard', () => {
    beforeEach(mockScroll);
    afterEach(() => vi.restoreAllMocks());

    const press = (key: string, o: KeyboardEventInit = {}, on: EventTarget | null = null) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o });
      (on ?? document.activeElement!).dispatchEvent(event);
      return event;
    };
    const canvasOf = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-test="canvas"]')!;
    const stops = (el: HTMLElement) =>
      Array.from(canvasOf(el).querySelectorAll<HTMLElement>('a, button')).filter(
        (stop) => stop.tabIndex === 0,
      );

    it('the tiles are one tab stop, and no check ring is one', async () => {
      const { el, fixture, focused } = await long(ITEMS, []);
      const canvas = canvasOf(el);
      expect(canvas.getAttribute('role')).toBe('group');
      expect(canvas.getAttribute('aria-label')).toBe('Photos');
      expect(canvas.tabIndex).toBe(0);
      expect(stops(el)).toEqual([]);
      canvas.focus();
      await fixture.whenStable();
      expect(focused()).toBe('a');
      expect(canvas.tabIndex).toBe(-1);
      expect(
        stops(el)
          .filter((stop) => stop.matches('a'))
          .map((a) => a.dataset['id']),
      ).toEqual(['a']);
      expect(stops(el).filter((stop) => stop.matches('[data-test="tile-check"]'))).toEqual([]);
    });

    it("Shift+Tab reaches the ring of the focused tile's month only", async () => {
      const { el, fixture } = await long(ITEMS, []);
      const rings = () =>
        Array.from(el.querySelectorAll<HTMLElement>('[data-test="group-ring"]')).map(
          (ring) => ring.tabIndex,
        );
      expect(rings()).toEqual([-1, -1]);
      canvasOf(el).focus();
      await fixture.whenStable();
      expect(rings()).toEqual([0, -1]);
      press('ArrowRight');
      press('ArrowRight');
      await fixture.whenStable();
      expect(rings()).toEqual([-1, 0]);
    });

    it('arrows cross into the next month', async () => {
      const { el, fixture, focused } = await long(ITEMS, []);
      canvasOf(el).focus();
      for (const id of ['b', 'c', 'c']) {
        press('ArrowRight');
        await fixture.whenStable();
        expect(focused()).toBe(id);
      }
      press('ArrowUp');
      await fixture.whenStable();
      expect(['a', 'b']).toContain(focused());
    });

    it('at a month still loading the focus stays and the page scrolls on, never past it', async () => {
      const items = [...many('2024-03', 200), ...many('2024-01', 200)];
      const { fixture, focused, reveal, el } = await long(items, [idle('2024-02', 400)]);
      const rest = () => {
        const gap = el.querySelector<HTMLElement>('[data-test="month-rest"]')!;
        const month = gap.closest<HTMLElement>('[data-test="month"]')!;
        const top = parseFloat(month.style.insetBlockStart) + parseFloat(gap.style.insetBlockStart);
        return { top, end: top + parseFloat(gap.style.blockSize) };
      };
      await reveal('2024-03-199', '2024-03');
      let before = scrollY;
      press('ArrowDown');
      await fixture.whenStable();
      expect(scrollY - before).toBeCloseTo(window.innerHeight / 2, 0);
      for (let i = 0; i < 5; i++) press('ArrowDown');
      await fixture.whenStable();
      expect(scrollY).toBeCloseTo(rest().top, 0);
      expect(focused()).toBe('2024-03-199');

      await reveal('2024-01-0', '2024-01');
      before = scrollY;
      press('ArrowUp');
      await fixture.whenStable();
      expect(before - scrollY).toBeCloseTo(window.innerHeight / 2, 0);
      for (let i = 0; i < 5; i++) press('ArrowUp');
      await fixture.whenStable();
      expect(scrollY).toBeCloseTo(rest().end - window.innerHeight, 0);
      expect(focused()).toBe('2024-01-0');
    });

    it('goes to tiles that are not rendered yet, and keeps each whole on the screen', async () => {
      const { el, fixture, focused, rowTop } = await long(many('2024-03', 2000), []);
      canvasOf(el).focus();
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) {
        press('ArrowDown');
        await fixture.whenStable();
        seen.add(focused()!);
        const height = parseFloat(
          document.activeElement!.closest<HTMLElement>('.row')!.style.blockSize,
        );
        expect(rowTop()).toBeGreaterThanOrEqual(-0.5);
        expect(rowTop() + height).toBeLessThanOrEqual(window.innerHeight + 0.5);
      }
      expect(seen.size).toBe(40);
      expect(scrollY).toBeGreaterThan(5000);
      for (let i = 0; i < 10; i++) {
        press('ArrowUp');
        await fixture.whenStable();
        expect(rowTop()).toBeGreaterThanOrEqual(-0.5);
      }
    });

    it('Space selects, and Shift+arrow selects on the way', async () => {
      const { el, store, fixture, focused } = await long(ITEMS, []);
      canvasOf(el).focus();
      press(' ');
      expect(store.toggle.mock.calls).toEqual([['a']]);
      press('ArrowRight', { shiftKey: true });
      await fixture.whenStable();
      press('ArrowRight', { shiftKey: true });
      await fixture.whenStable();
      expect(store.stretch.mock.calls).toEqual([
        ['a', 'b', true],
        ['a', 'c', false],
      ]);
      expect(focused()).toBe('c');
    });

    it('Enter opens the photo while selecting too, as the timeline does', async () => {
      const { el, store, fixture, router } = await long(ITEMS, []);
      const go = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      store.toggle('b');
      await fixture.whenStable();
      store.toggle.mockClear();
      canvasOf(el).focus();
      expect(press('Enter').defaultPrevented).toBe(true);
      expect(go).toHaveBeenCalledWith(['/photos', 'a'], {
        state: { fromTimeline: true },
        queryParamsHandling: 'preserve',
      });
      expect(store.toggle).not.toHaveBeenCalled();
    });

    it.each(['Delete', 'Backspace'])('%s moves the selection to the trash', async (key) => {
      const { store, fixture, dialog, snack } = await long(ITEMS, []);
      press(key, {}, document.body);
      expect(store.deleteSelected).not.toHaveBeenCalled();
      store.toggle('a');
      await fixture.whenStable();
      press(key, {}, document.body);
      await vi.waitFor(() => expect(snack).toHaveBeenCalled());
      expect(dialog).not.toHaveBeenCalled();
      expect(store.deleteSelected).toHaveBeenCalledTimes(1);
      store.toggle('b');
      store.toggle('c');
      await fixture.whenStable();
      press(key, {}, document.body);
      expect(dialog).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(store.deleteSelected).toHaveBeenCalledTimes(2));
    });

    it('a second Delete waits for the first', async () => {
      const { store, fixture, dialog } = await long(ITEMS, []);
      store.toggle('a');
      store.toggle('b');
      await fixture.whenStable();
      let answer!: (ids: string[]) => void;
      store.deleteSelected.mockImplementationOnce(
        () => new Promise<string[]>((resolve) => (answer = resolve)),
      );
      press('Delete', {}, document.body);
      await vi.waitFor(() => expect(store.deleteSelected).toHaveBeenCalledTimes(1));
      press('Delete', {}, document.body);
      await fixture.whenStable();
      expect(dialog).toHaveBeenCalledTimes(1);
      answer(['a', 'b']);
      await fixture.whenStable();
      press('Delete', {}, document.body);
      expect(dialog).toHaveBeenCalledTimes(2);
    });

    it('Cancel gives the keyboard back to the photos', async () => {
      const { el, store, fixture, focused } = await long(ITEMS, []);
      store.gathering.set(true);
      await fixture.whenStable();
      el.querySelector<HTMLElement>('[data-test="selection-stop"]')!.focus();
      store.gathering.set(false);
      await fixture.whenStable();
      expect(focused()).toBe('a');
    });

    it('Delete does nothing without the right to all of them, or while more is loading', async () => {
      const items = [tile('a', '2024-03-02T10:00:00.000', { canDelete: false }), ITEMS[1]!];
      const { store, fixture, dialog } = await long(items, []);
      store.toggle('a');
      store.toggle('b');
      await fixture.whenStable();
      press('Delete', {}, document.body);
      store.toggle('a');
      store.gathering.set(true);
      await fixture.whenStable();
      press('Delete', {}, document.body);
      expect(dialog).not.toHaveBeenCalled();
      expect(store.deleteSelected).not.toHaveBeenCalled();
    });

    it('Esc stops gathering first, then clears the selection', async () => {
      const { store } = await long(ITEMS, []);
      store.toggle('a');
      store.gathering.set(true);
      press('Escape', {}, document.body);
      expect(store.stopGathering).toHaveBeenCalledTimes(1);
      expect(store.clearSelection).not.toHaveBeenCalled();
      store.gathering.set(false);
      press('Escape', {}, document.body);
      expect(store.clearSelection).toHaveBeenCalledTimes(1);
    });

    it('Esc and Delete in the open photo leave the selection alone', async () => {
      const { store, router, fixture } = await long(ITEMS, []);
      store.toggle('a');
      await router.navigateByUrl('/photos/b');
      await fixture.whenStable();
      press('Escape', {}, document.body);
      press('Delete', {}, document.body);
      expect(store.clearSelection).not.toHaveBeenCalled();
      expect(store.deleteSelected).not.toHaveBeenCalled();
      await router.navigateByUrl('/');
      await fixture.whenStable();
      press('Escape', {}, document.body);
      expect(store.clearSelection).toHaveBeenCalledTimes(1);
    });

    it('the focus stays on its photo when a month above loads and when the tile size changes', async () => {
      const page = await long(many('2024-01', 300), [idle('2024-03', 50)]);
      const { store, fixture, focused, reveal } = page;
      await reveal('2024-01-40', '2024-01');
      store.states.set([]);
      store.items.set([...many('2024-03', 80), ...many('2024-01', 300)]);
      await fixture.whenStable();
      expect(focused()).toBe('2024-01-40');
      TestBed.inject(TileSizeService).set('small');
      await fixture.whenStable();
      expect(focused()).toBe('2024-01-40');
    });

    it('the focus goes to the next photo when its own is deleted', async () => {
      const { el, store, fixture, focused } = await long(ITEMS, []);
      canvasOf(el).focus();
      press('ArrowRight');
      await fixture.whenStable();
      press(' ');
      press('Delete');
      await vi.waitFor(() => expect(store.deleteSelected).toHaveBeenCalled());
      await fixture.whenStable();
      expect(focused()).toBe('c');
    });
  });

  it('tiles link to /photos/<id>', async () => {
    const { el } = await render();
    const links = Array.from(el.querySelectorAll('a[data-test="photo-link"]'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/photos/a',
      '/photos/b',
      '/photos/c',
    ]);
    expect(links[0]!.querySelector('[data-test="photo-tile"]')).not.toBeNull();
  });

  it('shows the empty state with an upload button for members only', async () => {
    const member = await render({ items: [], months: [] });
    expect(member.el.querySelector('[data-test="timeline-empty"]')).not.toBeNull();
    expect(member.el.querySelector('[data-test="empty-upload"]')).not.toBeNull();
    // PDFs can be picked too: they go up as documents.
    expect(member.el.querySelector<HTMLInputElement>('[data-test="empty-files"]')?.accept).toBe(
      'image/*,video/*,application/pdf,.zip',
    );
    TestBed.resetTestingModule();
    const viewer = await render({ items: [], months: [], permissions: ['asset:read'] });
    expect(viewer.el.querySelector('[data-test="timeline-empty"]')).not.toBeNull();
    expect(viewer.el.querySelector('[data-test="empty-upload"]')).toBeNull();
  });

  describe('favorites', () => {
    const READ = { permissions: ['asset:read'] };
    const UNDER = { favorite: true } as const;
    const starred = [
      tile('a', '2024-03-02T10:00:00.000', { favorite: true }),
      tile('b', '2024-03-01T10:00:00.000'),
    ];
    type Page = Awaited<ReturnType<typeof render>>;

    async function open(o: Parameters<typeof render>[0] = {}) {
      const page = await render({ items: starred, months: [], ...o });
      document.body.append(page.el);
      return page;
    }
    const star = (page: Page, id: string) =>
      page.el.querySelector<HTMLElement>(`[data-id="${id}"] [data-test="tile-star"]`);
    const click = async (page: Page, hook: string) => {
      document.querySelector<HTMLElement>(`[data-test="${hook}"]`)!.click();
      await page.fixture.whenStable();
    };
    const pressF = async (page: Page) => {
      page.el.querySelector<HTMLElement>('[data-test="canvas"]')!.focus();
      await page.fixture.whenStable();
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'а', code: 'KeyF', bubbles: true, cancelable: true }),
      );
      await page.fixture.whenStable();
    };

    it('the star on a tile marks it or takes the mark off, and F does too; nothing opens', async () => {
      const page = await open(READ);
      star(page, 'b')!.click();
      star(page, 'a')!.click();
      await pressF(page);
      expect(page.marks.mock.calls).toEqual([
        [['b'], true],
        [['a'], false],
        [['a'], false],
      ]);
      expect(page.router.url).toBe('/');
      expect(page.snack).not.toHaveBeenCalled();
    });

    it('Undo is offered only when the photo leaves the filter', async () => {
      const page = await open();
      page.store.query.set(UNDER);
      star(page, 'b')!.click();
      expect(page.snack).not.toHaveBeenCalled();
      star(page, 'a')!.click();
      expect(page.snack).toHaveBeenCalledWith('Removed from favorites: 1', 'Undo', {
        duration: 8000,
      });
    });

    it('while selecting a star cannot be pressed, and F does nothing', async () => {
      const page = await open();
      page.store.toggle('b');
      await page.fixture.whenStable();
      expect(star(page, 'a')).toBeNull();
      await pressF(page);
      expect(page.marks).not.toHaveBeenCalled();
    });

    it('the selection is marked, or the marks taken off when all are favorites', async () => {
      const page = await open(READ);
      page.store.toggle('a');
      page.store.toggle('b');
      await page.fixture.whenStable();
      await click(page, 'selection-more');
      await click(page, 'selection-favorite');
      expect(page.store.starSelected).toHaveBeenLastCalledWith(true);
      page.store.toggle('b');
      page.store.query.set(UNDER);
      await page.fixture.whenStable();
      await click(page, 'selection-favorite');
      expect(page.store.starSelected).toHaveBeenLastCalledWith(false);
      await vi.waitFor(() =>
        expect(page.snack).toHaveBeenCalledWith('Removed from favorites: 1', 'Undo', {
          duration: 8000,
        }),
      );
    });

    it('a viewer has the condition too, first in the panel', async () => {
      const page = await open(READ);
      await click(page, 'filter');
      const group = document.querySelector('[data-test="filter-panel"] [role="group"]')!;
      expect(group.querySelector('[data-test="filter-favorite-yes"]')).not.toBeNull();
      await click(page, 'filter-favorite-yes');
      await vi.waitFor(() => expect(page.router.url).toBe('/?favorite=yes'));
      expect(page.store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, favorite: 'yes' });
    });
  });

  describe('a personal archive', () => {
    const PRIVATE = ITEMS.map((i) => ({ ...i, visibility: 'private' as const }));
    const all = (hook: string) => document.querySelectorAll(`[data-test="${hook}"]`);
    const settle = async (page: Awaited<ReturnType<typeof render>>) => {
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        await page.fixture.whenStable();
      }
    };
    const press = async (page: Awaited<ReturnType<typeof render>>, hook: string) => {
      document.querySelector<HTMLElement>(`[data-test="${hook}"]`)!.click();
      await settle(page);
    };

    it('has no locks and no "Whose"', async () => {
      const page = await render({
        items: PRIVATE,
        personal: () => true,
        url: '/?show=private&kind=photo',
      });
      document.body.append(page.el);
      expect(page.store.apply.mock.calls).toEqual([[{ ...NO_FILTER, kind: 'photo' }]]);
      expect(all('photo-tile').length).toBeGreaterThan(0);
      expect(all('tile-private')).toHaveLength(0);
      expect(all('tile-lock')).toHaveLength(0);
      expect(all('filter-chip-show')).toHaveLength(0);
      expect(all('filter-chip-kind')).toHaveLength(1);
      await press(page, 'filter');
      expect(all('filter-kind-photo')).toHaveLength(1);
      expect(all('filter-show-mine')).toHaveLength(0);
    });

    it('offers neither to show nor to hide a selection', async () => {
      const page = await render({
        items: [PRIVATE[0]!, ITEMS[1]!, ITEMS[2]!],
        personal: () => true,
      });
      document.body.append(page.el);
      page.store.toggle('a');
      page.store.toggle('b');
      await settle(page);
      await press(page, 'selection-more');
      expect(all('selection-favorite')).toHaveLength(1);
      expect(all('selection-share')).toHaveLength(0);
      expect(all('selection-hide')).toHaveLength(0);
    });

    it('when somebody joins the locks come back, and the place and selection stay', async () => {
      mockScroll();
      const personal = signal(true);
      const page = await long(PRIVATE, MONTHS, { personal });
      page.store.toggle('a');
      window.scrollBy({ top: 300 });
      await settle(page);
      const tiles = [...all('photo-tile')];
      personal.set(false);
      await settle(page);
      expect(all('tile-private').length).toBeGreaterThan(0);
      expect([...all('photo-tile')]).toEqual(tiles);
      expect(page.store.selected()).toEqual(new Set(['a']));
      expect(scrollY).toBe(300);
      expect(page.store.apply).toHaveBeenCalledTimes(1);
      expect(page.store.load).not.toHaveBeenCalled();
    });

    it('when everyone has left "Whose" goes, and the other conditions stay', async () => {
      const personal = signal(false);
      const page = await render({ personal, url: '/?show=mine&kind=photo' });
      expect(page.store.apply).toHaveBeenLastCalledWith({
        ...NO_FILTER,
        show: 'mine',
        kind: 'photo',
      });
      personal.set(true);
      await settle(page);
      expect(page.store.apply).toHaveBeenCalledTimes(2);
      expect(page.store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, kind: 'photo' });
    });
  });

  describe('the filter', () => {
    const at = (el: HTMLElement, hook: string) => el.querySelector(`[data-test="${hook}"]`);
    /** Presses what may also be in an overlay, and waits for the address. */
    async function press(page: Awaited<ReturnType<typeof render>>, hook: string) {
      const button = document.querySelector<HTMLElement>(`[data-test="${hook}"]`)!;
      button.focus();
      button.click();
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        await page.fixture.whenStable();
      }
    }
    async function open(o: Parameters<typeof render>[0]) {
      const page = await render(o);
      document.body.append(page.el);
      return page;
    }

    it('applies the filter of the address once, before anything is read', async () => {
      const { store } = await render({ url: '/?show=private&uploaded=day' });
      expect(store.apply.mock.calls).toEqual([
        [{ ...NO_FILTER, show: 'private', uploaded: 'day' }],
      ]);
      expect(store.load).not.toHaveBeenCalled();
    });

    it('a choice changes the address in place, and the other conditions stay', async () => {
      const page = await open({ url: '/?uploaded=week' });
      const navigate = vi.spyOn(page.router, 'navigate');
      await press(page, 'filter');
      await press(page, 'filter-kind-video');
      expect(page.router.url).toBe('/?uploaded=week&kind=video');
      expect(navigate.mock.lastCall![1]).toMatchObject({ replaceUrl: true });
      expect(page.store.apply).toHaveBeenLastCalledWith({
        ...NO_FILTER,
        uploaded: 'week',
        kind: 'video',
      });
      await press(page, 'filter-chip-uploaded');
      expect(page.router.url).toBe('/?kind=video');
    });

    it('Clear brings the whole timeline back, and so does a plain link to it', async () => {
      const page = await open({ url: '/?show=mine&kind=photo' });
      await press(page, 'filter-chips-clear');
      expect(page.router.url).toBe('/');
      expect(page.store.apply).toHaveBeenLastCalledWith(NO_FILTER);
      expect(at(page.el, 'filter-chips-clear')).toBeNull();
      expect(document.activeElement).toBe(at(page.el, 'filter'));
      await page.router.navigateByUrl('/?show=mine');
      await page.fixture.whenStable();
      await page.router.navigateByUrl('/');
      await page.fixture.whenStable();
      expect(page.store.apply).toHaveBeenLastCalledWith(NO_FILTER);
    });

    it('a tile and Enter open the viewer with the filter in the address', async () => {
      const page = await open({ url: '/?show=private' });
      const link = page.el.querySelector<HTMLElement>('[data-id="a"]')!;
      expect(link.getAttribute('href')).toBe('/photos/a?show=private');
      link.focus();
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await page.fixture.whenStable();
      expect(page.router.url).toBe('/photos/a?show=private');
    });

    describe('by people', () => {
      const VALYA = '01980000-0000-7000-8000-000000000001';
      const PETR = '01980000-0000-7000-8000-000000000002';
      const GONE = '01980000-0000-7000-8000-000000000003';
      const family = async () => ({
        people: [
          aPerson(VALYA, { name: 'Grandma Valya', photoCount: 7 }),
          aPerson(PETR, { name: 'Пётр', photoCount: 2 }),
        ],
      });
      const chips = () =>
        [...document.querySelectorAll('[data-test="filter-chip-person"]')].map((chip) =>
          chip.getAttribute('aria-label'),
        );
      const box = (id: string) => `filter-person-row-${id}`;
      /** Ticks or unticks somebody in the open panel. */
      async function tick(page: Awaited<ReturnType<typeof render>>, id: string) {
        document
          .querySelector<HTMLElement>(`[data-test="${box(id)}"] input[type="checkbox"]`)!
          .click();
        for (let i = 0; i < 3; i++) {
          await new Promise((resolve) => setTimeout(resolve));
          await page.fixture.whenStable();
        }
      }

      it('those picked go into the address beside the other conditions, and come off one by one', async () => {
        const page = await open({ url: '/?kind=photo', people: family });
        // Nobody is asked for before they are needed.
        expect(page.people).not.toHaveBeenCalled();
        await press(page, 'filter');
        expect(page.people).toHaveBeenCalledTimes(1);
        await tick(page, VALYA);
        expect(page.router.url).toBe(`/?kind=photo&person=${VALYA}`);
        await tick(page, PETR);
        expect(page.router.url).toBe(`/?kind=photo&person=${VALYA},${PETR}`);
        expect(page.store.apply).toHaveBeenLastCalledWith({
          ...{ ...NO_FILTER, kind: 'photo', person: [VALYA, PETR] },
        });
        expect(chips()).toEqual(['Remove: Grandma Valya', 'Remove: Пётр']);
        expect(at(page.el, 'filter-count')!.textContent!.trim()).toBe('3');
        await press(page, 'filter-chip-person');
        expect(page.router.url).toBe(`/?kind=photo&person=${PETR}`);
        await tick(page, PETR);
        expect(page.router.url).toBe('/?kind=photo');
        await tick(page, PETR);
        await press(page, 'filter-clear');
        expect(page.router.url).toBe('/');
      });

      it('two ticked at once are both asked for', async () => {
        const page = await open({ people: family });
        await press(page, 'filter');
        void tick(page, VALYA);
        await tick(page, PETR);
        expect(page.router.url).toBe(`/?person=${VALYA},${PETR}`);
        // What the address says is where the next change starts.
        await page.router.navigateByUrl(`/?person=${PETR}`);
        await page.fixture.whenStable();
        await press(page, 'filter-kind-photo');
        expect(page.router.url).toBe(`/?person=${PETR}&kind=photo`);
      });

      it('with nine, of two ticked at once only the first is taken, and the other unticks', async () => {
        const ids = Array.from({ length: 12 }, (_, n) => VALYA.slice(0, -2) + (n + 10));
        const people = async () => ({
          people: ids.map((id, n) => aPerson(id, { name: `Person ${n}`, photoCount: n + 1 })),
        });
        const page = await open({ url: `/?person=${ids.slice(0, 9).join(',')}`, people });
        await press(page, 'filter');
        const input = (id: string) =>
          document.querySelector<HTMLInputElement>(`[data-test="${box(id)}"] input`)!;
        void tick(page, ids[9]!);
        await tick(page, ids[10]!);
        expect(page.router.url).toBe(`/?person=${ids.slice(0, 10).join(',')}`);
        expect(input(ids[9]!).checked).toBe(true);
        expect(input(ids[10]!).checked).toBe(false);
        // Nothing of it is left for the next change.
        await tick(page, ids[0]!);
        expect(page.router.url).toBe(`/?person=${ids.slice(1, 10).join(',')}`);
      });

      it('names those of the address once they are known; one the family has not is unknown', async () => {
        let answer!: () => void;
        const people = () =>
          new Promise<{ people: Person[] }>((resolve) => (answer = () => resolve(family())));
        const page = await open({ url: `/?person=${VALYA}&person=junk,${GONE}`, people });
        expect(page.store.apply.mock.calls).toEqual([[{ ...NO_FILTER, person: [VALYA, GONE] }]]);
        expect(chips()).toEqual(['Remove: Person', 'Remove: Person']);
        answer();
        await vi.waitFor(() =>
          expect(chips()).toEqual(['Remove: Grandma Valya', 'Remove: Unknown person']),
        );
        expect(page.people).toHaveBeenCalledTimes(1);
      });

      it('people that do not load leave the photos, and the condition can go', async () => {
        const page = await open({
          url: `/?person=${VALYA}`,
          people: () => Promise.reject(new Error('offline')),
        });
        expect(page.el.querySelectorAll('[data-test="photo-tile"]').length).toBeGreaterThan(0);
        expect(chips()).toEqual(['Remove: Person']);
        await press(page, 'filter');
        expect(document.querySelector('[data-test="filter-people-failed"]')).not.toBeNull();
        page.people.mockImplementation(family);
        await press(page, 'filter-people-retry');
        expect(chips()).toEqual(['Remove: Grandma Valya']);
        expect(document.querySelector('[data-test="filter-people-failed"]')).toBeNull();
        await press(page, 'filter-chip-person');
        expect(page.router.url).toBe('/');
      });

      it('the names stay when a later reading fails', async () => {
        const page = await open({ url: `/?person=${VALYA}`, people: family });
        page.people.mockRejectedValue(new Error('offline'));
        await press(page, 'filter');
        expect(chips()).toEqual(['Remove: Grandma Valya']);
        expect(document.querySelector(`[data-test="${box(PETR)}"]`)).not.toBeNull();
      });

      it('a photo opens with them in the address', async () => {
        const page = await open({ url: `/?person=${VALYA},${PETR}`, people: family });
        expect(page.el.querySelector('[data-id="a"]')!.getAttribute('href')).toBe(
          `/photos/a?person=${VALYA},${PETR}`,
        );
      });
    });

    describe('by tags', () => {
      const chips = () =>
        [...document.querySelectorAll('[data-test="filter-chip-tag"]')].map((chip) =>
          chip.getAttribute('aria-label'),
        );
      const tags = async () => ({
        tags: [
          { name: 'Дача', photos: 7, documents: 0 },
          { name: 'Лето, 1990', photos: 2, documents: 1 },
        ],
      });

      it('?tag= asks all requests for it, shows a chip with its name, and the chip takes it off', async () => {
        const page = await open({ url: `/?tag=${encodeURIComponent('дача')}` });
        expect(page.store.apply.mock.calls).toEqual([[{ ...NO_FILTER, tag: ['дача'] }]]);
        expect(chips()).toEqual(['Remove: дача']);
        // The name is in the address: nothing to ask for.
        expect(page.tags).not.toHaveBeenCalled();
        await press(page, 'filter-chip-tag');
        expect(page.router.url).toBe('/');
      });

      it('those picked go into the address, one parameter each', async () => {
        const page = await open({ url: '/?kind=photo&tag=x', tags });
        await press(page, 'filter');
        expect(page.tags).toHaveBeenCalledTimes(1);
        const boxes = document.querySelectorAll<HTMLElement>(
          '[data-test="filter-tag-row"] input[type="checkbox"]',
        );
        boxes[1]!.click();
        boxes[2]!.click();
        await vi.waitFor(() =>
          expect(page.store.apply).toHaveBeenLastCalledWith({
            ...{ ...NO_FILTER, kind: 'photo', tag: ['x', 'Дача', 'Лето, 1990'] },
          }),
        );
        expect(page.router.parseUrl(page.router.url).queryParamMap.getAll('tag')).toEqual([
          ...['x', 'Дача', 'Лето, 1990'],
        ]);
        await vi.waitFor(() =>
          expect(chips()).toEqual(['Remove: x', 'Remove: Дача', 'Remove: Лето, 1990']),
        );
      });

      it('any name survives the address, a reload and the links of the photos', async () => {
        const names = ['a,b', 'R&D', 'C++', '#1', '50%', '👶', 'x=y?/;'];
        const query = names.map((name) => `tag=${encodeURIComponent(name)}`).join('&');
        const page = await open({ url: `/?${query}` });
        expect(page.store.apply).toHaveBeenLastCalledWith({ ...NO_FILTER, tag: names });
        const link = page.el.querySelector('[data-id="a"]')!.getAttribute('href')!;
        for (const url of [page.router.url, link]) {
          expect(new URL(url, 'http://x').searchParams.getAll('tag')).toEqual(names);
        }
      });
    });

    it('nothing matches: says so and offers to clear, not to upload', async () => {
      const page = await open({ url: '/?kind=video', items: [], months: [], lang: 'ru' });
      // As the store does when it has nothing to show meanwhile.
      page.store.apply.mockImplementation(() => page.store.loaded.set(false));
      expect(at(page.el, 'timeline-empty')).toBeNull();
      const none = at(page.el, 'timeline-none')!;
      expect(none.closest('[role="status"]')).not.toBeNull();
      expect(none.textContent).toContain('Ничего не нашлось');
      expect(at(page.el, 'filter')).not.toBeNull();
      await press(page, 'none-clear');
      expect(page.router.url).toBe('/');
      expect(document.activeElement).toBe(at(page.el, 'filter'));
    });

    describe('and the search', () => {
      const field = (page: Awaited<ReturnType<typeof render>>) =>
        at(page.el, 'photo-search') as HTMLInputElement | null;
      async function type(page: Awaited<ReturnType<typeof render>>, text: string) {
        const input = field(page)!;
        input.focus();
        input.value = text;
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        for (let i = 0; i < 3; i++) {
          await new Promise((resolve) => setTimeout(resolve));
          await page.fixture.whenStable();
        }
      }

      it('finds in place, for a viewer too, and the tiles carry it on', async () => {
        const page = await open({ permissions: ['asset:read'], url: '/?kind=photo' });
        await type(page, 'дача');
        expect(page.store.apply).toHaveBeenLastCalledWith({
          ...NO_FILTER,
          ...{ kind: 'photo', q: 'дача' },
        });
        const link = page.el.querySelector('[data-id="a"]')!.getAttribute('href')!;
        expect(new URL(link, 'http://x').searchParams.get('q')).toBe('дача');
        // It is no condition of the filter's.
        expect(at(page.el, 'filter-count')!.textContent!.trim()).toBe('1');
        expect(document.activeElement).toBe(field(page));
      });

      it('stays the same field, in focus, while photos come and go', async () => {
        const page = await open({});
        const input = field(page);
        await type(page, 'ничего');
        page.store.items.set([]);
        page.store.states.set([]);
        await page.fixture.whenStable();
        expect(at(page.el, 'timeline-none')).not.toBeNull();
        page.store.loaded.set(false);
        await page.fixture.whenStable();
        page.store.loaded.set(true);
        page.store.items.set(ITEMS);
        await page.fixture.whenStable();
        expect(field(page)).toBe(input);
        expect(document.activeElement).toBe(input);
      });

      it('nothing found: names what was asked as typed, and clears it', async () => {
        const text = `<b>{{x}} {a} 'б`;
        const url = `/?q=${encodeURIComponent(text)}`;
        const page = await open({ url, items: [], months: [] });
        expect(at(page.el, 'timeline-empty')).toBeNull();
        expect(at(page.el, 'timeline-none')!.querySelector('h2')!.textContent!.trim()).toBe(
          `Nothing found for “${text}”`,
        );
        expect(at(page.el, 'none-clear')!.textContent!.trim()).toBe('Clear search');
        // As the store does when it has nothing to show meanwhile.
        page.store.apply.mockImplementation(() => page.store.loaded.set(false));
        await press(page, 'none-clear');
        expect(page.router.url).toBe('/');
        expect(document.activeElement).toBe(field(page));
      });

      it('nothing found with a filter on too: clears both', async () => {
        const url = '/?kind=video&q=дача';
        const page = await open({ url, items: [], months: [], lang: 'ru' });
        const none = at(page.el, 'timeline-none')!;
        expect(none.textContent).toContain('По запросу «дача» ничего не найдено');
        expect(at(page.el, 'none-clear')!.textContent!.trim()).toBe('Сбросить поиск и фильтр');
        await press(page, 'none-clear');
        expect(page.router.url).toBe('/');
      });

      it('keys pressed in it are not the page’s', async () => {
        const page = await open({ url: '/?q=дача' });
        page.store.toggle('a');
        for (const key of ['Delete', 'Backspace', 'Escape', 'ArrowLeft', 'Home']) {
          const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
          field(page)!.dispatchEvent(event);
        }
        await page.fixture.whenStable();
        expect(page.store.deleteSelected).not.toHaveBeenCalled();
        expect(page.dialog).not.toHaveBeenCalled();
        expect(page.store.clearSelection).not.toHaveBeenCalled();
      });

      it('a phone opens it with a button, which leaves a text alone', async () => {
        const page = await open({});
        const button = at(page.el, 'photo-search-open') as HTMLButtonElement;
        const row = field(page)!.closest('sk-photo-search')!;
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(row.classList).toContain('folded');
        button.click();
        // At once: a phone shows its keyboard only for a press.
        expect(row.classList).not.toContain('folded');
        expect(document.activeElement).toBe(field(page));
        expect(button.getAttribute('aria-expanded')).toBe('true');
        button.click();
        await page.fixture.whenStable();
        expect(row.classList).toContain('folded');
        await type(page, 'дача');
        expect(row.classList).not.toContain('folded');
        button.click();
        expect(row.classList).not.toContain('folded');
        expect(document.activeElement).toBe(field(page));
      });

      it('on a phone a text from the address, once taken away, leaves the row open', async () => {
        const page = await open({ url: '/?q=дача' });
        const row = field(page)!.closest('sk-photo-search')!;
        await press(page, 'photo-search-clear');
        expect(page.router.url).toBe('/');
        expect(row.classList).not.toContain('folded');
        expect(document.activeElement).toBe(field(page));
        await press(page, 'photo-search-open');
        expect(row.classList).toContain('folded');
      });
    });

    it('an empty archive has no search either', async () => {
      const { el } = await render({ items: [], months: [] });
      expect(at(el, 'photo-search')).toBeNull();
      expect(at(el, 'photo-search-open')).toBeNull();
    });

    it('an empty archive has no Filter button', async () => {
      const { el } = await render({ items: [], months: [] });
      expect(at(el, 'filter')).toBeNull();
    });

    it('the button, and its panel, stay while the next filter’s photos are on the way', async () => {
      const page = await open({ url: '/?kind=video', items: [], months: [] });
      await press(page, 'filter');
      page.store.loaded.set(false);
      await press(page, 'filter-kind-video');
      expect(document.querySelector('[data-test="filter-panel"]')).not.toBeNull();
      expect(at(page.el, 'timeline-empty')).toBeNull();
    });

    it('a viewer is offered Whose too: they may have photos from when they uploaded', async () => {
      const page = await open({ url: '/?show=mine', permissions: ['asset:read'] });
      expect(at(page.el, 'filter-chip-show')).not.toBeNull();
      await press(page, 'filter');
      for (const choice of ['filter-show-mine', 'filter-show-private', 'filter-kind-video']) {
        expect(document.querySelector(`[data-test="${choice}"]`)).not.toBeNull();
      }
    });

    it('while selecting the conditions stay and cannot be changed', async () => {
      const { el, store, fixture } = await render({ url: '/?show=mine' });
      store.toggle('a');
      await fixture.whenStable();
      expect(hidden(at(el, 'filter'))).toBe(true);
      expect((at(el, 'filter-chip-show') as HTMLButtonElement).disabled).toBe(true);
    });

    it('a failed reading shows the error and neither message', async () => {
      const page = await render({ url: '/?kind=video', items: [], months: [] });
      page.store.error.set(true);
      await page.fixture.whenStable();
      expect(page.el.querySelector('[role="alert"]')).not.toBeNull();
      expect(at(page.el, 'timeline-none')).toBeNull();
      expect(at(page.el, 'timeline-empty')).toBeNull();
    });
  });

  it('hands dropped files to UploadHub and offers a link to /upload', async () => {
    const { el, snack, fixture } = await render();
    const hub = TestBed.inject(UploadHub);
    const got: File[][] = [];
    hub.requests.subscribe((request) => got.push([...request.files]));
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const dropped = [new File(['x'], 'a.jpg', { type: 'image/jpeg' })];
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { items: [], files: dropped },
    });
    el.querySelector('[data-test="timeline"]')!.dispatchEvent(drop);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    expect(got).toEqual([dropped]);
    expect(snack).toHaveBeenCalledWith('Uploading 1 file', 'Show', expect.anything());
    expect(navigate).toHaveBeenCalledWith('/upload');
  });

  it('counts only the files the queue took, and leaves a drop it took none of to the indicator', async () => {
    const { el, snack, fixture } = await render();
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const hub = TestBed.inject(UploadHub);
    hub.requests.subscribe((request) =>
      request.taken?.(Promise.resolve(request.files.filter((f) => f.type === 'image/jpeg').length)),
    );
    const dropFiles = async (files: File[]) => {
      const drop = Object.assign(new Event('drop', { cancelable: true }), {
        dataTransfer: { items: [], files },
      });
      el.querySelector('[data-test="timeline"]')!.dispatchEvent(drop);
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    };
    const docx = new File(['x'], 'notes.docx');
    await dropFiles([new File(['x'], 'a.jpg', { type: 'image/jpeg' }), docx]);
    expect(snack).toHaveBeenCalledWith('Uploading 1 file', 'Show', expect.anything());
    snack.mockClear();
    await dropFiles([docx]);
    expect(snack).not.toHaveBeenCalled();
  });

  it('says how many files of a ZIP are uploading', async () => {
    const { el, snack, fixture } = await render();
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    TestBed.inject(UploadHub).requests.subscribe((r) => r.taken?.(Promise.resolve(3)));
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { items: [], files: [new File(['x'], 'photos.zip')] },
    });
    el.querySelector('[data-test="timeline"]')!.dispatchEvent(drop);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    expect(snack).toHaveBeenCalledWith('Uploading 3 files', 'Show', expect.anything());
  });

  it('says a dropped archive must be unpacked, and still uploads the rest', async () => {
    const { el, snack, fixture } = await render({ lang: 'ru' });
    const hub = TestBed.inject(UploadHub);
    const got: File[][] = [];
    hub.requests.subscribe((request) => got.push([...request.files]));
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const dropped = [
      new File(['x'], 'photos.rar'),
      new File(['x'], 'a.jpg', { type: 'image/jpeg' }),
    ];
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { items: [], files: dropped },
    });
    el.querySelector('[data-test="timeline"]')!.dispatchEvent(drop);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    expect(got).toEqual([dropped]);
    expect(snack).toHaveBeenCalledWith(
      'photos.rar — это архив: распакуйте его и перетащите папку',
      'Показать',
      expect.anything(),
    );
  });

  it('ignores drops from viewers', async () => {
    const { el, snack, fixture } = await render({ permissions: ['asset:read'] });
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { items: [], files: [new File(['x'], 'a.jpg')] },
    });
    el.querySelector('[data-test="timeline"]')!.dispatchEvent(drop);
    await fixture.whenStable();
    expect(snack).not.toHaveBeenCalled();
  });

  it('says so when there is no family', async () => {
    const { el, store } = await render({ family: null });
    expect(el.querySelector('[data-test="no-family"]')?.textContent?.trim()).toBe(
      'You are not in any family. Ask a family member for an invitation.',
    );
    expect(store.load).not.toHaveBeenCalled();
  });

  describe('selection', () => {
    const link = (el: HTMLElement, id: string) =>
      el.querySelector<HTMLElement>(`a[data-test="photo-link"][data-id="${id}"]`)!;
    const pointer = (type: string) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        button: 0,
        clientX: 10,
        clientY: 10,
        pointerType: 'touch',
      });
    const click = (target: HTMLElement) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      target.querySelector('[data-test="photo-tile"]')!.dispatchEvent(event);
      return event;
    };

    it('a long press starts selection and a tap then toggles', async () => {
      const { el, store } = await render();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
      vi.useFakeTimers();
      try {
        link(el, 'a').dispatchEvent(pointer('pointerdown'));
        await vi.advanceTimersByTimeAsync(499);
        expect(store.toggle).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(store.toggle).toHaveBeenCalledWith('a');
        link(el, 'a').dispatchEvent(pointer('pointerup'));
        // The click that ends the long press neither opens the viewer nor toggles again.
        expect(click(link(el, 'a')).defaultPrevented).toBe(true);
        expect(store.toggle).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(0);
        click(link(el, 'b'));
        expect(store.toggle).toHaveBeenLastCalledWith('b');
        expect([...store.selected()]).toEqual(['a', 'b']);
        expect(navigate).not.toHaveBeenCalled();
        // A short press is a tap.
        link(el, 'c').dispatchEvent(pointer('pointerdown'));
        await vi.advanceTimersByTimeAsync(200);
        link(el, 'c').dispatchEvent(pointer('pointerup'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(store.toggle).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a long press with no click after it does not swallow the next click', async () => {
      const { el, store } = await render();
      vi.useFakeTimers();
      try {
        // Held, then released off the tile (or a touch whose context menu ate the click).
        link(el, 'a').dispatchEvent(pointer('pointerdown'));
        await vi.advanceTimersByTimeAsync(500);
        link(el, 'a').dispatchEvent(pointer('pointerleave'));
        expect(store.toggle).toHaveBeenCalledWith('a');
        // The next press is a plain tap on another tile: it toggles that tile.
        link(el, 'b').dispatchEvent(pointer('pointerdown'));
        link(el, 'b').dispatchEvent(pointer('pointerup'));
        click(link(el, 'b'));
        expect(store.toggle).toHaveBeenLastCalledWith('b');
        expect([...store.selected()]).toEqual(['a', 'b']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('Add to album is offered to whoever may add, and the selection goes to the flow', async () => {
      const items = [ITEMS[0]!, { ...ITEMS[1]!, visibility: 'private' as const }];
      const add = { run: vi.fn(async () => ({ albumId: 'x', shared: ['b'], complete: true })) };
      const { el, store, fixture } = await render({
        items,
        permissions: ['asset:read', 'asset:delete', 'album:create'],
        add,
      });
      store.toggle('a');
      store.toggle('b');
      await fixture.whenStable();
      (el.querySelector('[data-test="selection-add"]') as HTMLElement).click();
      await fixture.whenStable();
      expect(add.run).toHaveBeenCalledWith([
        { id: 'a', ownPrivate: false },
        { id: 'b', ownPrivate: true },
      ]);
      expect(store.patchVisibility).toHaveBeenCalledWith(['b'], 'family');
      expect(store.clearSelection).toHaveBeenCalled();
    });

    it('photos added only in part: those shown to the family follow, the selection stays', async () => {
      const add = {
        run: vi.fn(async () => ({ albumId: 'x', shared: ['a'], complete: false })),
      };
      const { el, store, fixture } = await render({
        permissions: ['asset:read', 'asset:create', 'asset:delete', 'album:create'],
        add,
      });
      store.toggle('a');
      store.toggle('c');
      await fixture.whenStable();
      (el.querySelector('[data-test="selection-add"]') as HTMLElement).click();
      await vi.waitFor(() => expect(store.patchVisibility).toHaveBeenCalledWith(['a'], 'family'));
      expect(store.clearSelection).not.toHaveBeenCalled();
    });

    it('Tags is in More for whoever may upload; after Save the selection is cleared', async () => {
      const tagging = vi.fn(async (ids: readonly string[]) => [...ids]);
      const more = async (permissions: string[]) => {
        const page = await render({ permissions, tagging, items: OTHERS });
        for (const id of ['a', 'c']) page.store.toggle(id);
        await page.fixture.whenStable();
        (page.el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
        await page.fixture.whenStable();
        return {
          ...page,
          tags: document.querySelector<HTMLElement>('[data-test="selection-tags"]'),
        };
      };
      expect((await more(['asset:read'])).tags).toBeNull();
      TestBed.resetTestingModule();
      const { tags, store } = await more(['asset:read', 'asset:create']);
      tags!.click();
      await vi.waitFor(() => expect(store.selectedCount()).toBe(0));
      expect(tagging).toHaveBeenCalledExactlyOnceWith(['a', 'c']);
    });

    it('what failed stays selected', async () => {
      const { el, store, fixture } = await render({ tagging: async () => ['a'] });
      for (const id of ['a', 'c']) store.toggle(id);
      await fixture.whenStable();
      (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
      await fixture.whenStable();
      document.querySelector<HTMLElement>('[data-test="selection-tags"]')!.click();
      await vi.waitFor(() => expect([...store.selected()]).toEqual(['c']));
    });

    it('Place is there for the same people; what is done with is let go', async () => {
      const placing = vi.fn(async () => ['a']);
      for (const permissions of [['asset:read'], ['asset:read', 'asset:create']]) {
        TestBed.resetTestingModule();
        const { el, store, fixture } = await render({ permissions, placing, items: OTHERS });
        for (const id of ['a', 'c']) store.toggle(id);
        await fixture.whenStable();
        (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
        await fixture.whenStable();
        const place = document.querySelector<HTMLElement>('[data-test="selection-place"]');
        expect(place !== null).toBe(permissions.length > 1);
        if (!place) continue;
        place.click();
        await vi.waitFor(() => expect([...store.selected()]).toEqual(['c']));
        expect(placing).toHaveBeenCalledExactlyOnceWith(['a', 'c']);
      }
    });

    it('a viewer has Tags and Place when every selected photo is their own', async () => {
      const items = ITEMS.map((item) => ({ ...item, canChangeVisibility: item.id !== 'c' }));
      for (const [ids, offered] of [
        [['a'], true],
        [['a', 'b'], true],
        [['a', 'c'], false],
      ] as const) {
        TestBed.resetTestingModule();
        const { el, store, fixture } = await render({ permissions: ['asset:read'], items });
        for (const id of ids) store.toggle(id);
        await fixture.whenStable();
        (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
        await fixture.whenStable();
        for (const action of ['selection-tags', 'selection-place']) {
          expect(document.querySelector(`[data-test="${action}"]`) !== null).toBe(offered);
        }
      }
    });

    it('no Add to album without album:create', async () => {
      const { el, store, fixture } = await render({
        permissions: ['asset:read', 'asset:delete'],
      });
      store.toggle('a');
      await fixture.whenStable();
      expect(el.querySelector('[data-test="selection-bar"]')).not.toBeNull();
      expect(el.querySelector('[data-test="selection-add"]')).toBeNull();
    });

    it('Esc clears the selection', async () => {
      const { store, fixture } = await render();
      store.toggle('a');
      await fixture.whenStable();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(store.clearSelection).toHaveBeenCalled();
      expect(store.selectedCount()).toBe(0);
    });

    it('the bar covers the header while selecting and hides Delete when not allowed', async () => {
      const items = [ITEMS[0]!, { ...ITEMS[1]!, canDelete: false }, ITEMS[2]!];
      const { el, store, fixture } = await render({ items });
      expect(el.querySelector('[data-test="selection-bar"]')).toBeNull();
      expect(hidden(el.querySelector('h1'))).toBe(false);
      store.toggle('a');
      await fixture.whenStable();
      expect(hidden(el.querySelector('h1'))).toBe(true);
      const bar = el.querySelector('[data-test="selection-bar"]')!;
      expect(bar.querySelector('[data-test="selection-count"]')?.textContent?.trim()).toBe(
        'Selected: 1',
      );
      expect(bar.querySelector('[data-test="selection-delete"]')).toBeNull();
      await openMore(el, fixture);
      expect(document.querySelector('[data-test="selection-delete"]')).not.toBeNull();
      await closeMore(fixture);
      store.toggle('b');
      await fixture.whenStable();
      await openMore(el, fixture);
      expect(document.querySelector('[data-test="selection-delete"]')).toBeNull();
      await closeMore(fixture);
      (bar.querySelector('[data-test="selection-clear"]') as HTMLElement).click();
      expect(store.clearSelection).toHaveBeenCalled();
    });

    it('delete asks first for several items, then shows "2 items moved to trash" with Undo, and Undo restores', async () => {
      const { el, store, snack, dialog, fixture } = await render();
      store.toggle('a');
      store.toggle('c');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-delete"]') as HTMLElement).click();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(dialog).toHaveBeenCalledWith(ConfirmTrashDialog, { data: { count: 2 } });
      expect(store.deleteSelected).toHaveBeenCalled();
      expect(snack).toHaveBeenCalledWith('2 items moved to trash', 'Undo', {
        duration: 8000,
      });
      expect(store.restore).toHaveBeenCalledWith(['a', 'c']);
      expect(el.querySelectorAll('[data-test="photo-tile"]')).toHaveLength(1);
      TestBed.resetTestingModule();
      const ru = await render({ lang: 'ru' });
      ru.store.toggle('a');
      await ru.fixture.whenStable();
      await openMore(ru.el, ru.fixture);
      (document.querySelector('[data-test="selection-delete"]') as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(ru.snack).toHaveBeenCalledWith('1 объект перемещён в корзину', 'Отменить', {
        duration: 8000,
      });
      // A single item goes without asking: Undo is enough.
      expect(ru.dialog).not.toHaveBeenCalled();
    });

    it('Make a document takes the photos out with Undo and Open', async () => {
      const { el, store, actions, fixture } = await render({ choose: 0 });
      store.toggle('a');
      store.toggle('c');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-make-document"]') as HTMLElement).click();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(store.makeDocuments).toHaveBeenCalled();
      expect(actions).toHaveBeenCalledWith('2 photos moved to documents', ['Undo', 'Open'], {
        duration: 8000,
      });
      expect(store.undoDocuments).toHaveBeenCalledWith(['a', 'c']);
      expect(el.querySelectorAll('[data-test="photo-tile"]')).toHaveLength(1);
    });

    it('Open goes to the document, or to Documents for several', async () => {
      const one = await render({ choose: 1, lang: 'ru' });
      const navigate = vi.spyOn(one.router, 'navigateByUrl').mockResolvedValue(true);
      one.store.toggle('a');
      await one.fixture.whenStable();
      await openMore(one.el, one.fixture);
      (document.querySelector('[data-test="selection-make-document"]') as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(one.actions).toHaveBeenCalledWith(
        '1 фото перенесено в документы',
        ['Отменить', 'Открыть'],
        { duration: 8000 },
      );
      expect(navigate).toHaveBeenCalledWith('/documents/a');
      expect(one.store.undoDocuments).not.toHaveBeenCalled();
      await closeMore(one.fixture);
      TestBed.resetTestingModule();
      const two = await render({ choose: 1 });
      const go = vi.spyOn(two.router, 'navigateByUrl').mockResolvedValue(true);
      two.store.toggle('a');
      two.store.toggle('c');
      await two.fixture.whenStable();
      await openMore(two.el, two.fixture);
      (document.querySelector('[data-test="selection-make-document"]') as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(go).toHaveBeenCalledWith('/documents');
    });

    it('no Make a document for a video or someone else’s photo', async () => {
      const { el, store, fixture } = await render({
        items: [...ITEMS, tile('o', '2023-12-20T10:00:00.000', { canChangeVisibility: false })],
      });
      store.toggle('b');
      await fixture.whenStable();
      await openMore(el, fixture);
      expect(document.querySelector('[data-test="selection-make-document"]')).toBeNull();
      await closeMore(fixture);
      store.toggle('b');
      store.toggle('o');
      await fixture.whenStable();
      await openMore(el, fixture);
      expect(document.querySelector('[data-test="selection-make-document"]')).toBeNull();
    });

    it('says so when the photos could not be made documents', async () => {
      const { el, store, snack, fixture } = await render();
      store.makeDocuments.mockRejectedValueOnce({ status: 409 });
      store.toggle('a');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-make-document"]') as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(snack).toHaveBeenCalledWith("Couldn't make it a document", undefined, {
        duration: 8000,
      });
    });

    describe('joining', () => {
      type View = Awaited<ReturnType<typeof render>>;
      const join = async ({ el, fixture }: View) => {
        await fixture.whenStable();
        await openMore(el, fixture);
        (document.querySelector('[data-test="selection-join"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve));
        await fixture.whenStable();
      };

      it('joins them and offers Undo and Open', async () => {
        const undone = await render({ choose: 0 });
        undone.store.toggle('a');
        undone.store.toggle('c');
        await join(undone);
        expect(undone.actions).toHaveBeenCalledWith('Joined into a document', ['Undo', 'Open'], {
          duration: 8000,
        });
        expect(undone.store.undoJoin).toHaveBeenCalledExactlyOnceWith('doc');
        expect(undone.el.querySelectorAll('[data-test="photo-tile"]')).toHaveLength(1);
        await closeMore(undone.fixture);
        TestBed.resetTestingModule();

        const opened = await render({ choose: 1, lang: 'ru' });
        const navigate = vi.spyOn(opened.router, 'navigateByUrl').mockResolvedValue(true);
        opened.store.toggle('a');
        opened.store.toggle('c');
        await join(opened);
        expect(opened.actions).toHaveBeenCalledWith(
          'Объединено в документ',
          ['Отменить', 'Открыть'],
          { duration: 8000 },
        );
        expect(navigate).toHaveBeenCalledWith('/documents/doc');
        expect(opened.store.undoJoin).not.toHaveBeenCalled();
      });

      describe('a private one among them, so that the document is private', () => {
        const albums = [{ id: 'trip', title: 'Trip', assetIds: ['c'] }];
        const joined = async (o: Partial<FakeHider>, choose = 0) => {
          const hider = Object.assign(new FakeHider(), o);
          const items = ITEMS.map((item) => ({
            ...item,
            visibility: item.id === 'a' ? ('private' as const) : ('family' as const),
          }));
          const view = await render({ items, hider, choose });
          view.store.toggle('a');
          view.store.toggle('c');
          await join(view);
          return view;
        };

        it('asks before the others leave their family albums, and Undo puts them back', async () => {
          const { hider, store } = await joined({ albums });
          expect(hider.ask).toHaveBeenCalledExactlyOnceWith(['a', 'c']);
          expect(store.joinSelection).toHaveBeenCalledOnce();
          expect(store.undoJoin).toHaveBeenCalledExactlyOnceWith('doc');
          expect(hider.putBack).toHaveBeenCalledExactlyOnceWith(albums, ['a', 'c']);
        });

        it('cancelled, joins nothing and keeps the selection', async () => {
          const { store, actions } = await joined({ albums: null });
          expect(store.joinSelection).not.toHaveBeenCalled();
          expect(store.selectedCount()).toBe(2);
          expect(actions).not.toHaveBeenCalled();
        });

        it('takes them apart also for who may not add to albums', async () => {
          const { hider, store } = await joined({ albums, mayAdd: false });
          expect(store.undoJoin).toHaveBeenCalledOnce();
          expect(hider.putBack).not.toHaveBeenCalled();
        });
      });

      it('asks nothing when all of them are the family’s', async () => {
        const items = ITEMS.map((item) => ({ ...item, visibility: 'family' as const }));
        const view = await render({ items });
        view.store.toggle('a');
        view.store.toggle('c');
        await join(view);
        expect(view.hider.ask).not.toHaveBeenCalled();
        expect(view.store.joinSelection).toHaveBeenCalledOnce();
      });

      it('says that there may be 100 pages at most', async () => {
        const view = await render({
          items: Array.from({ length: 101 }, (_, i) => tile(`p${i}`, '2023-12-20T10:00:00.000')),
        });
        for (let i = 0; i < 101; i++) view.store.toggle(`p${i}`);
        await join(view);
        expect(view.snack).toHaveBeenCalledWith('A document has 100 pages at most', undefined, {
          duration: 8000,
        });
        expect(view.store.joinSelection).not.toHaveBeenCalled();
        expect(view.store.selectedCount()).toBe(101);
      });

      it.each([
        ['PAGE_NOT_READY', 'One of the pictures is still being prepared. Try again in a minute'],
        ['PAGE_NOT_SUPPORTED', "Couldn't join them into a document"],
      ])('says when it could not: %s', async (code, message) => {
        const view = await render();
        view.store.joinSelection.mockRejectedValueOnce({ error: { code, params: { id: 'a' } } });
        view.store.toggle('a');
        view.store.toggle('c');
        await join(view);
        expect(view.snack).toHaveBeenCalledWith(message, undefined, { duration: 8000 });
        expect(view.store.selectedCount()).toBe(2);
      });

      it('says when they could not be taken apart again', async () => {
        const view = await render({ choose: 0 });
        view.store.undoJoin.mockRejectedValueOnce({ status: 500 });
        view.store.toggle('a');
        view.store.toggle('c');
        await join(view);
        expect(view.snack).toHaveBeenCalledWith("Couldn't move it back to photos", undefined, {
          duration: 8000,
        });
      });
    });

    it('a cancelled confirmation deletes nothing and keeps the selection', async () => {
      const { el, store, snack, dialog, fixture } = await render({ confirm: false });
      store.toggle('a');
      store.toggle('c');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-delete"]') as HTMLElement).click();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(dialog).toHaveBeenCalled();
      expect(store.deleteSelected).not.toHaveBeenCalled();
      expect(snack).not.toHaveBeenCalled();
      expect(store.selectedCount()).toBe(2);
    });

    it('the confirmation names the count and is not a danger action', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          fileLoader,
          provideTranslocoScope('gallery'),
          { provide: MAT_DIALOG_DATA, useValue: { count: 5 } },
        ],
      });
      TestBed.inject(AppearanceService).setLang('ru');
      const fixture = TestBed.createComponent(ConfirmTrashDialog);
      for (let i = 0; i < 3; i++) {
        await fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
      }
      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('Переместить 5 объектов в корзину?');
      expect(el.textContent).toContain('30 дней');
      const confirm = el.querySelector('[data-test="trash-confirm"]')!;
      expect(confirm.textContent?.trim()).toBe('В корзину');
      expect(confirm.classList.contains('danger')).toBe(false);
    });

    it('the bar keeps Show to family and Make private in its More menu, by what is selected', async () => {
      const items = [
        { ...ITEMS[0]!, visibility: 'private' as const },
        ITEMS[1]!,
        { ...ITEMS[2]!, canChangeVisibility: false },
      ];
      const { el, store, fixture } = await render({ items, lang: 'ru' });
      const inBar = (hook: string) => el.querySelector(`[data-test="${hook}"]`) !== null;
      const inMenu = (hook: string) => document.querySelector(`[data-test="${hook}"]`) !== null;
      store.toggle('a');
      await fixture.whenStable();
      expect([inBar('selection-share'), inBar('selection-more')]).toEqual([false, true]);
      await openMore(el, fixture);
      expect([inMenu('selection-share'), inMenu('selection-hide')]).toEqual([true, false]);
      expect(document.querySelector('[data-test="selection-share"]')?.textContent?.trim()).toBe(
        'Показать семье',
      );
      await closeMore(fixture);
      store.toggle('b');
      await fixture.whenStable();
      await openMore(el, fixture);
      expect([inMenu('selection-share'), inMenu('selection-hide')]).toEqual([true, true]);
      expect(document.querySelector('[data-test="selection-hide"]')?.textContent?.trim()).toBe(
        'Сделать личными',
      );
      await closeMore(fixture);
      store.toggle('c');
      await fixture.whenStable();
      await openMore(el, fixture);
      expect([inMenu('selection-share'), inMenu('selection-hide')]).toEqual([false, false]);
      await closeMore(fixture);
    });

    it('sharing a selection clears it, says how many, and Undo makes them private again', async () => {
      const items = [{ ...ITEMS[0]!, visibility: 'private' as const }, ITEMS[1]!, ITEMS[2]!];
      const { el, store, snack, fixture } = await render({ items });
      store.setVisibility.mockResolvedValueOnce(['a']);
      store.toggle('a');
      store.toggle('b');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-share"]') as HTMLElement).click();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(store.setVisibility).toHaveBeenCalledWith(['a', 'b'], 'family', false);
      expect(store.selectedCount()).toBe(0);
      expect(snack).toHaveBeenCalledWith('1 item is now visible to the family', 'Undo', {
        duration: 8000,
      });
      // The fake snack-bar presses Undo at once: only what changed goes back.
      // It may have been put into an album meanwhile: nothing is asked, and it leaves.
      expect(store.setVisibility).toHaveBeenLastCalledWith(['a'], 'private', true);
    });

    it('the lock on an own tile switches who sees it, with Undo; nothing opens', async () => {
      const items = [
        { ...ITEMS[0]!, visibility: 'private' as const, canChangeVisibility: true },
        { ...ITEMS[1]!, visibility: 'family' as const, canChangeVisibility: true },
        { ...ITEMS[2]!, visibility: 'family' as const, canChangeVisibility: false },
      ];
      const { el, store, snack, fixture, router, hider } = await render({ items });
      const lock = (n: number) =>
        el.querySelector<HTMLElement>(`[data-id="${items[n]!.id}"] [data-test="tile-lock"]`);
      expect(lock(2)).toBeNull();
      lock(0)!.click();
      // Pressed again before the server answers: nothing more is sent.
      lock(0)!.click();
      expect(store.setVisibility.mock.calls).toEqual([[[items[0]!.id], 'family', false]]);
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(snack).toHaveBeenCalledWith('1 item is now visible to the family', 'Undo', {
        duration: 8000,
      });
      // The fake snack-bar presses Undo at once.
      expect(store.setVisibility).toHaveBeenLastCalledWith([items[0]!.id], 'private', true);
      lock(1)!.click();
      lock(1)!.click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(hider.ask.mock.calls).toEqual([[[items[1]!.id]]]);
      expect(store.setVisibility).toHaveBeenCalledWith([items[1]!.id], 'private', false);
      expect(router.url).toBe('/');
    });

    it('a lock that was out of date follows the server, and a failure says so', async () => {
      const items = [{ ...ITEMS[0]!, visibility: 'private' as const, canChangeVisibility: true }];
      const { el, store, snack, fixture } = await render({ items });
      const press = async () => {
        el.querySelector<HTMLElement>('[data-test="tile-lock"]')!.click();
        await fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
      };
      store.setVisibility.mockResolvedValueOnce([]);
      await press();
      expect(store.patchVisibility).toHaveBeenCalledWith([items[0]!.id], 'family');
      expect(snack).not.toHaveBeenCalled();
      store.setVisibility.mockRejectedValueOnce(new Error('offline'));
      await press();
      expect(snack).toHaveBeenCalledWith('Could not change who sees them. Try again', undefined, {
        duration: 8000,
      });
    });

    describe('of photos in family albums', () => {
      const albums = [{ id: 'x', title: 'Lake', assetIds: ['a'] }];
      const hide = async (o: { albums: typeof albums | null; mayAdd?: boolean }) => {
        const hider = Object.assign(new FakeHider(), o);
        const r = await render({ items: [...ITEMS], hider });
        r.store.toggle('a');
        r.store.toggle('b');
        await r.fixture.whenStable();
        await openMore(r.el, r.fixture);
        (document.querySelector('[data-test="selection-hide"]') as HTMLElement).click();
        await r.fixture.whenStable();
        await new Promise((resolve) => setTimeout(resolve));
        return r;
      };

      it('asks first; Undo shows them again and puts them back', async () => {
        const { store, hider, snack } = await hide({ albums });
        expect(hider.ask).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
        // The fake snack-bar presses Undo at once.
        expect(store.setVisibility.mock.calls).toEqual([
          [['a', 'b'], 'private', true],
          [['a', 'b'], 'family', false],
        ]);
        expect(hider.putBack).toHaveBeenCalledExactlyOnceWith(albums, ['a', 'b']);
        expect(snack).toHaveBeenCalledExactlyOnceWith('2 items are now private', 'Undo', {
          duration: 8000,
        });
      });

      it('changes nothing when the question is cancelled', async () => {
        const { store, snack } = await hide({ albums: null });
        expect(store.setVisibility).not.toHaveBeenCalled();
        expect(store.selectedCount()).toBe(2);
        expect(snack).not.toHaveBeenCalled();
      });

      it('offers no Undo to who could not put them back', async () => {
        const { store, snack } = await hide({ albums, mayAdd: false });
        expect(store.setVisibility).toHaveBeenCalledExactlyOnceWith(['a', 'b'], 'private', true);
        expect(snack).toHaveBeenCalledExactlyOnceWith('2 items are now private', undefined, {
          duration: 8000,
        });
      });
    });

    it('a failed change says so and keeps the selection', async () => {
      const items = [ITEMS[0]!, ITEMS[1]!, ITEMS[2]!];
      const { el, store, snack, fixture } = await render({ items });
      store.setVisibility.mockRejectedValueOnce(new Error('offline'));
      store.toggle('a');
      await fixture.whenStable();
      await openMore(el, fixture);
      (document.querySelector('[data-test="selection-hide"]') as HTMLElement).click();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      expect(store.setVisibility).toHaveBeenCalledWith(['a'], 'private', false);
      expect(snack).toHaveBeenCalledWith('Could not change who sees them. Try again', undefined, {
        duration: 8000,
      });
      expect(store.selectedCount()).toBe(1);
    });

    it('a viewer can select and their bar offers only Download and favorites', async () => {
      const items = ITEMS.map((item) => ({
        ...item,
        canDelete: false,
        canChangeVisibility: false,
      }));
      const { el, store, fixture } = await render({ items, permissions: ['asset:read'] });
      expect(el.querySelector('sk-photo-tile.selectable')).not.toBeNull();
      store.toggle('a');
      await fixture.whenStable();
      expect(el.querySelector('[data-test="selection-download"]')).not.toBeNull();
      expect(el.querySelector('[data-test="selection-add"]')).toBeNull();
      el.querySelector<HTMLElement>('[data-test="selection-more"]')!.click();
      await fixture.whenStable();
      const more = [...document.querySelectorAll('.mat-mdc-menu-panel [data-test]')];
      expect(more.map((item) => item.getAttribute('data-test'))).toEqual(['selection-favorite']);
    });

    it('Download hands the selected ids to the hub and keeps the selection', async () => {
      const { el, store, fixture } = await render();
      const request = vi.spyOn(TestBed.inject(DownloadHub), 'request');
      store.toggle('a');
      store.toggle('c');
      await fixture.whenStable();
      (el.querySelector('[data-test="selection-download"]') as HTMLElement).click();
      expect(request).toHaveBeenCalledExactlyOnceWith({ assetIds: ['a', 'c'] });
      expect(store.selectedCount()).toBe(2);
    });
  });

  it('has no literal text in the selection bar', () => {
    expect(literalText(`${UI}/selection-bar.html`)).toBe('');
    expect(literalText(`${UI}/confirm-trash.dialog.html`)).toBe('');
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/timeline.page.html`)).toBe('');
  });
  it('owns its store: leaving the page stops polling, and the next visit starts empty', async () => {
    vi.useFakeTimers();
    try {
      const api = {
        monthPage: vi.fn(async () => ({
          items: [tile('p', '2024-03-02T10:00:00.000', { status: 'processing' })],
          nextCursor: null,
        })),
        summary: vi.fn(async () => ({
          months: [{ month: '2024-03', photos: 1, videos: 0, ratio: 1 }],
        })),
        asset: vi.fn(async (id: string) =>
          tile(id, '2024-03-02T10:00:00.000', { status: 'processing' }),
        ),
      };
      TestBed.configureTestingModule({
        providers: [
          provideWebCore(),
          provideRouter([]),
          provideIcons(),
          fileLoader,
          provideTranslocoScope('gallery'),
          { provide: AuthService, useValue: fakeAuth(['asset:read']) },
          { provide: TimelineApi, useValue: api },
        ],
      });
      const first = TestBed.createComponent(TimelinePage);
      await vi.advanceTimersByTimeAsync(100);
      const store = first.componentRef.injector.get(TimelineStore);
      expect(store.items()).toHaveLength(1);
      first.destroy();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(api.asset).not.toHaveBeenCalled();
      const second = TestBed.createComponent(TimelinePage);
      expect(second.componentRef.injector.get(TimelineStore)).not.toBe(store);
      second.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

async function openMore(
  el: HTMLElement,
  fixture: { whenStable(): Promise<unknown> },
): Promise<void> {
  (el.querySelector('[data-test="selection-more"]') as HTMLElement).click();
  await fixture.whenStable();
}

async function closeMore(fixture: { whenStable(): Promise<unknown> }): Promise<void> {
  // Not Escape: on the timeline Escape also clears the selection.
  (document.querySelector('.cdk-overlay-backdrop') as HTMLElement | null)?.click();
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve, 200));
}
