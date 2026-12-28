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
import { type PeopleChoice, PeopleFilter } from './people-filter';
import { focusLost } from './pick-rows';
import { type TagsChoice, TagsFilter } from './tags-filter';

/** One group of choices, of which at most one is on. */
export interface FilterSection {
  key: string;
  values: readonly string[];
}
/**
 * `label`: the name of what has no text of its own (a person, a tag); `unknown`: there is no such person
 * in the family; `called`: the key of what is said of a place without a name. With none of them,
 * that is not known yet.
 */
export type Condition = {
  key: string;
  value: string;
  label?: string;
  unknown?: true;
  called?: string;
};
/** `value` null takes the condition off. */
export type ConditionChange = { key: string; value: string | null };

const NO_PEOPLE: PeopleChoice = { list: null, failed: false, max: 0 };
const NO_TAGS: TagsChoice = { list: null, failed: false, max: 0 };

/** The choices of the filter. Each is applied at once; Done only closes the panel. */
@Component({
  selector: 'sk-filter-panel',
  imports: [MatButtonModule, PeopleFilter, TagsFilter, TranslocoPipe],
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
  readonly tags = input(NO_TAGS);
  /** The name of a tag picked, or let go. */
  readonly tagToggled = output<string>();
  readonly tagsRetried = output<void>();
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
  /** Those picked, by name. */
  protected readonly picked = computed(() =>
    this.active().flatMap(({ key, value }) => (key === 'tag' ? value : [])),
  );
  /** As with the people. */
  private readonly tagsOffered = linkedSignal<TagsChoice['list'], boolean>({
    source: () => this.tags().list,
    computation: (list, before) => before?.value || list?.some((tag) => tag.photos > 0) === true,
  });
  protected readonly tagged = computed(
    () => this.picked().length > 0 || this.tags().failed || this.tagsOffered(),
  );
  private readonly finish = viewChild.required<MatButton>('finish');

  constructor() {
    // The people or the tags are gone, and the keyboard's place with them.
    for (const there of [this.peopled, this.tagged]) {
      let was = false;
      afterRenderEffect(() => {
        const before = was;
        was = there();
        if (before && !was && focusLost()) untracked(this.finish).focus();
      });
    }
  }

  /** Clear stays in its place when there is nothing to clear, or the focus on it would be lost. */
  protected clear(): void {
    if (this.active().length > 0) this.cleared.emit();
  }
}
