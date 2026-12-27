import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  afterRenderEffect,
  computed,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { PersonAvatar, matchPeople } from '@swarm-keeper/web-ui';

/** Somebody the photos can be filtered by; the API's `Person` fits it. */
export interface FilterPerson {
  id: string;
  name: string;
  faceId: string | null;
  /** Photos the caller sees them on. */
  photoCount: number;
}

/** Whom the filter offers. */
export interface PeopleChoice {
  /** The family's people; null: not known yet. */
  list: readonly FilterPerson[] | null;
  /** They could not be read. */
  failed: boolean;
  /** No more than this many can be picked. */
  max: number;
}

/** Besides those picked, as many show until somebody is searched for. */
const SHOWN = 8;

interface Known {
  byId: ReadonlyMap<string, FilterPerson>;
  offered: readonly string[];
}

/** Those of `a` in their order, then the others of `b`. */
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];

/** Whether what had the focus was taken off the page with it. */
export const focusLost = () => document.activeElement === document.body;

/**
 * Picks people for the filter: those picked already first, then those with photos, most photos
 * first. The ones picked always show, whatever is searched for and whether or not the family still
 * has them. Nobody moves under the hand: the order is the one it was made with, until the next time.
 */
@Component({
  selector: 'sk-people-filter',
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PersonAvatar,
    TranslocoPipe,
  ],
  templateUrl: './people-filter.html',
  styleUrl: './people-filter.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeopleFilter {
  readonly people = input.required<PeopleChoice>();
  /** Those picked, by id. */
  readonly chosen = input.required<readonly string[]>();
  /** The id of somebody picked, or let go. */
  readonly toggled = output<string>();
  readonly retried = output<void>();

  protected readonly text = signal('');
  /** Those picked when it was made. */
  private readonly first = linkedSignal<readonly string[], readonly string[]>({
    source: this.chosen,
    computation: (chosen, before) => before?.value ?? chosen,
  });
  /**
   * The people as they are known by now, and the order of those offered. A list read again adds to
   * the end of it, and takes nobody away.
   */
  private readonly known = linkedSignal<PeopleChoice['list'], Known>({
    source: () => this.people().list,
    computation: (list, before) => {
      const { byId, offered } = before?.value ?? { byId: new Map(), offered: [] };
      const pictured = (list ?? [])
        .filter((person) => person.photoCount > 0)
        .toSorted((a, b) => b.photoCount - a.photoCount);
      return {
        byId: new Map([...byId, ...(list ?? []).map((person) => [person.id, person] as const)]),
        offered: union(
          offered,
          pictured.map(({ id }) => id),
        ),
      };
    },
  });
  /** Before anybody is searched for. */
  private readonly opened = computed(() => {
    const others = this.known().offered.filter((id) => !this.first().includes(id));
    return [...this.first(), ...others.slice(0, SHOWN)];
  });
  protected readonly height = computed(() => this.opened().length);
  /** Those with the text searched for; null: nothing is. */
  protected readonly found = computed(() => {
    const { byId, offered } = this.known();
    if (!this.text().trim()) return null;
    return matchPeople(
      offered.map((id) => byId.get(id)!),
      this.text(),
    ).map(({ id }) => id);
  });
  /** Who shows: until the next search one let go by mistake is still there, and the focus too. */
  private readonly shown = linkedSignal<{ text: string; ids: readonly string[] }, string[]>({
    source: () => ({
      text: this.text(),
      ids: union(this.found() ?? this.opened(), this.chosen()),
    }),
    computation: ({ text, ids }, before) =>
      union(before?.source.text === text ? before.value : [], ids),
  });
  /** `name` null: nobody the family has, or not known yet. */
  protected readonly rows = computed(() =>
    this.shown().map((id) => {
      const { name = null, faceId = null } = this.known().byId.get(id) ?? {};
      return { id, name, faceId, on: this.chosen().includes(id) };
    }),
  );
  protected readonly full = computed(() => this.chosen().length >= this.people().max);

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly boxes = viewChildren(MatCheckbox);

  constructor() {
    // A box ticks itself. One pressed when there were enough already was not taken, and its
    // binding, false before and after, does not untick it.
    afterRenderEffect(() => {
      const chosen = this.chosen();
      for (const box of untracked(this.boxes)) box.checked = chosen.includes(box.value);
    });
    // Try again is gone, and the keyboard's place with it.
    let failed = false;
    afterRenderEffect(() => {
      const before = failed;
      failed = this.people().failed;
      if (before && !failed && focusLost()) untracked(this.field)?.nativeElement.focus();
    });
  }
}
