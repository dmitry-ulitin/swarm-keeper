import {
  ChangeDetectionStrategy,
  Component,
  afterRenderEffect,
  computed,
  input,
  linkedSignal,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { MatButton, MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { type PeopleChoice, PeopleFilter, focusLost } from './people-filter';

/** One group of choices, of which at most one is on. */
export interface FilterSection {
  key: string;
  values: readonly string[];
}
/**
 * `label`: the name of what has no text of its own (a person); `unknown`: there is no such person
 * in the family. With neither, that is not known yet.
 */
export type Condition = { key: string; value: string; label?: string; unknown?: true };
/** `value` null takes the condition off. */
export type ConditionChange = { key: string; value: string | null };

const NO_PEOPLE: PeopleChoice = { list: null, failed: false, max: 0 };

/** The choices of the filter. Each is applied at once; Done only closes the panel. */
@Component({
  selector: 'sk-filter-panel',
  imports: [MatButtonModule, PeopleFilter, TranslocoPipe],
  templateUrl: './filter-panel.html',
  styleUrl: './filter-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FilterPanel {
  readonly sections = input.required<readonly FilterSection[]>();
  readonly active = input.required<readonly Condition[]>();
  readonly people = input(NO_PEOPLE);
  /** The id of somebody picked, or let go. */
  readonly personToggled = output<string>();
  readonly peopleRetried = output<void>();
  readonly changed = output<ConditionChange>();
  readonly cleared = output<void>();
  readonly done = output<void>();

  /**
   * t(gallery.filter.favorite.title, gallery.filter.favorite.yes, gallery.filter.show.title, gallery.filter.show.mine, gallery.filter.show.private,
   * gallery.filter.uploaded.title, gallery.filter.uploaded.day, gallery.filter.uploaded.week,
   * gallery.filter.uploaded.month, gallery.filter.kind.title, gallery.filter.kind.photo,
   * gallery.filter.kind.video)
   */
  protected readonly groups = computed(() =>
    this.sections().map(({ key, values }) => {
      const on = this.active().find((condition) => condition.key === key)?.value;
      return {
        key,
        titleId: `filter-title-${key}`,
        choices: values.map((value) => ({ value, on: value === on })),
      };
    }),
  );

  /** Those picked, by id. */
  protected readonly persons = computed(() =>
    this.active().flatMap(({ key, value }) => (key === 'person' ? value : [])),
  );
  /** Somebody is on photos; a list read again does not take away those offered. */
  private readonly offered = linkedSignal<PeopleChoice['list'], boolean>({
    source: () => this.people().list,
    computation: (list, before) =>
      before?.value || list?.some((person) => person.photoCount > 0) === true,
  });
  /** Somebody is on photos, or was picked, or nobody knows. */
  protected readonly peopled = computed(
    () => this.persons().length > 0 || this.people().failed || this.offered(),
  );
  private readonly finish = viewChild.required<MatButton>('finish');

  constructor() {
    // The people are gone, and the keyboard's place with them.
    let peopled = false;
    afterRenderEffect(() => {
      const before = peopled;
      peopled = this.peopled();
      if (before && !peopled && focusLost()) untracked(this.finish).focus();
    });
  }

  /** Clear stays in its place when there is nothing to clear, or the focus on it would be lost. */
  protected clear(): void {
    if (this.active().length > 0) this.cleared.emit();
  }
}
