import {
  type ElementRef,
  type Signal,
  afterRenderEffect,
  computed,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import type { MatCheckbox } from '@angular/material/checkbox';
import { matchPeople } from '@swarm-keeper/web-ui';

/** Something the photos can be filtered by, several at once. */
export interface PickOption {
  id: string;
  name: string;
  /** Photos the caller sees with it: without any it is not offered. */
  count: number;
}

/** `name` null: there is no such one, or it is not known yet. */
export interface PickRow {
  id: string;
  name: string | null;
  on: boolean;
}

/** Besides those picked, as many show until something is searched for. */
const SHOWN = 8;

interface Known {
  byId: ReadonlyMap<string, PickOption>;
  offered: readonly string[];
}

/** Those of `a` in their order, then the others of `b`. */
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];

/** Whether what had the focus was taken off the page with it. */
export const focusLost = () => document.activeElement === document.body;

/**
 * The rows of a list to pick several from: those picked already first, then those with photos,
 * most photos first. The ones picked always show, whatever is searched for and whether or not they
 * are still there. Nothing moves under the hand: the order is the one it was made with, until the
 * next time.
 */
export class PickRows {
  /** What is searched for. */
  readonly text = signal('');
  /** Those picked when it was made. */
  private readonly first = linkedSignal<readonly string[], readonly string[]>({
    source: () => this.chosen(),
    computation: (chosen, before) => before?.value ?? chosen,
  });
  /**
   * The options as they are known by now, and the order of those offered. A list read again adds
   * to the end of it, and takes nothing away.
   */
  private readonly known = linkedSignal<readonly PickOption[] | null, Known>({
    source: () => this.options(),
    computation: (list, before) => {
      const { byId, offered } = before?.value ?? { byId: new Map(), offered: [] };
      const pictured = (list ?? [])
        .filter(({ count }) => count > 0)
        .toSorted((a, b) => b.count - a.count);
      return {
        byId: new Map([...byId, ...(list ?? []).map((option) => [option.id, option] as const)]),
        offered: union(
          offered,
          pictured.map(({ id }) => id),
        ),
      };
    },
  });
  /** Before anything is searched for. */
  private readonly opened = computed(() => {
    const others = this.known().offered.filter((id) => !this.first().includes(id));
    return [...this.first(), ...others.slice(0, SHOWN)];
  });
  /** The rows it opened with: the list keeps their height when a search leaves fewer. */
  readonly height = computed(() => this.opened().length);
  /** Those with the text searched for; null: nothing is. */
  readonly found = computed(() => {
    const { byId, offered } = this.known();
    if (!this.text().trim()) return null;
    return matchPeople(
      offered.map((id) => byId.get(id)!),
      this.text(),
    ).map(({ id }) => id);
  });
  /** What shows: until the next search one let go by mistake is still there, and the focus too. */
  private readonly shown = linkedSignal<{ text: string; ids: readonly string[] }, string[]>({
    source: () => ({
      text: this.text(),
      ids: union(this.found() ?? this.opened(), this.chosen()),
    }),
    computation: ({ text, ids }, before) =>
      union(before?.source.text === text ? before.value : [], ids),
  });
  readonly rows = computed<PickRow[]>(() =>
    this.shown().map((id) => ({
      id,
      name: this.known().byId.get(id)?.name ?? null,
      on: this.chosen().includes(id),
    })),
  );
  readonly full = computed(() => this.chosen().length >= this.max());

  /** `options` null: not known yet; `chosen`: those picked, by id; `max`: how many can be. */
  constructor(
    private readonly options: Signal<readonly PickOption[] | null>,
    private readonly chosen: Signal<readonly string[]>,
    private readonly max: Signal<number>,
  ) {}

  /**
   * Keeps the boxes, whose value is an id, at what is picked, and the keyboard's place when Try
   * again worked and is gone. Call in the component's constructor.
   */
  follow(
    boxes: Signal<readonly MatCheckbox[]>,
    failed: Signal<boolean>,
    field: Signal<ElementRef<HTMLInputElement> | undefined>,
  ): void {
    // A box ticks itself. One pressed when there were enough already was not taken, and its
    // binding, false before and after, does not untick it.
    afterRenderEffect(() => {
      const chosen = this.chosen();
      for (const box of untracked(boxes)) box.checked = chosen.includes(box.value);
    });
    let was = false;
    afterRenderEffect(() => {
      const before = was;
      was = failed();
      if (before && !was && focusLost()) untracked(field)?.nativeElement.focus();
    });
  }
}
