import {
  type Signal,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService, PeopleApi, TagsApi } from '@swarm-keeper/web-core';
import { sameTag } from '@swarm-keeper/web-ui';
import {
  type ChoiceKey,
  FILTER_SECTIONS,
  MAX_FILTER_TAGS,
  MAX_PEOPLE,
  NO_FILTER,
  type Person,
  type TimelineFilter,
  activeConditions,
  filterParams,
  parseFilter,
  sameFilter,
} from '../data-access';
import type { Condition, ConditionChange, Level, PeopleChoice, TagsChoice } from '../ui';

/** Where each level of the photos page lives. */
export const LEVEL_PATH: Record<Level, string> = { years: '/years', months: '/months', all: '/' };

/**
 * The filter of the photos page, on whichever level it is. The address holds it: it survives a
 * reload, and the viewer goes by the same. Create it in the page's injection context.
 */
export class PhotosFilter {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly api = inject(PeopleApi);
  private readonly tagsApi = inject(TagsApi);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  readonly value = computed<TimelineFilter>(
    () => parseFilter(this.params(), this.auth.personal()),
    { equal: sameFilter },
  );
  /** What was asked for last: the address follows a moment later, and two presses may be faster. */
  private readonly asked = linkedSignal(() => this.value());
  /** The family's people as last read; null: not read yet. They are asked for when needed. */
  private readonly known = signal<readonly Person[] | null>(null);
  private readonly failed = signal(false);
  private readings = 0;
  readonly people = computed<PeopleChoice>(() => ({
    ...{ list: this.known(), failed: this.failed(), max: MAX_PEOPLE },
  }));
  /** The tags in use as last read; null: not read yet. The panel asks for them. */
  private readonly knownTags = signal<TagsChoice['list']>(null);
  private readonly tagsFailed = signal(false);
  private tagReadings = 0;
  readonly tags = computed<TagsChoice>(() => ({
    ...{ list: this.knownTags(), failed: this.tagsFailed(), max: MAX_FILTER_TAGS },
  }));
  /** The conditions that are on, with the names of people and tags. */
  readonly conditions = computed<Condition[]>(() => {
    const known = this.known();
    return activeConditions(this.value()).map((condition) => {
      if (condition.key === 'tag') {
        const tag = this.knownTags()?.find(({ name }) => sameTag(name, condition.value));
        return { ...condition, label: tag?.name ?? condition.value };
      }
      if (condition.key !== 'person' || !known) return condition;
      const label = known.find(({ id }) => id === condition.value)?.name;
      return label === undefined ? { ...condition, unknown: true } : { ...condition, label };
    });
  });
  /** What the panel offers the caller. */
  readonly sections = computed(() => {
    const uploads = this.auth.permissions().includes('asset:create');
    const personal = this.auth.personal();
    return FILTER_SECTIONS.filter(
      ({ uploaders, family }) => (!uploaders || uploads) && (!family || !personal),
    );
  });

  constructor(readonly level: Signal<Level>) {
    // Somebody in the address needs a name.
    effect(() => {
      if (this.value().person.length === 0) return;
      untracked(() => {
        if (!this.known() && this.auth.activeFamily()) void this.readPeople();
      });
    });
  }

  /** Reads the people; those known stay until then, or if it fails. */
  async readPeople(): Promise<void> {
    const mine = ++this.readings;
    try {
      const { people } = await this.api.list();
      if (mine !== this.readings) return;
      this.known.set(people);
      this.failed.set(false);
    } catch {
      if (mine === this.readings) this.failed.set(true);
    }
  }

  /** Reads the tags, as `readPeople` does the people. */
  async readTags(): Promise<void> {
    const mine = ++this.tagReadings;
    try {
      const { tags } = await this.tagsApi.list();
      if (mine !== this.tagReadings) return;
      this.knownTags.set(tags);
      this.tagsFailed.set(false);
    } catch {
      if (mine === this.tagReadings) this.tagsFailed.set(true);
    }
  }

  change({ key, value }: ConditionChange): void {
    this.go({ ...this.asked(), [key as ChoiceKey]: value });
  }

  /** Asks for photos of somebody too, or no longer. */
  togglePerson(id: string): void {
    const { person } = this.asked();
    const others = person.filter((one) => one !== id);
    const adding = others.length === person.length;
    // The panel offers nobody more then, but two presses may be faster than it.
    if (adding && person.length >= MAX_PEOPLE) return;
    this.go({ ...this.asked(), person: adding ? [...person, id] : others });
  }

  /** Asks for photos with this tag too, or no longer. */
  toggleTag(name: string): void {
    const { tag } = this.asked();
    const others = tag.filter((one) => !sameTag(one, name));
    const adding = others.length === tag.length;
    if (adding && tag.length >= MAX_FILTER_TAGS) return;
    this.go({ ...this.asked(), tag: adding ? [...tag, name] : others });
  }

  remove({ key, value }: Condition): void {
    if (key === 'person') this.togglePerson(value);
    else if (key === 'tag') this.toggleTag(value);
    else this.change({ key, value: null });
  }

  clear(): void {
    this.go(NO_FILTER);
  }

  private go(filter: TimelineFilter): void {
    this.asked.set(filter);
    void this.router.navigate([LEVEL_PATH[this.level()]], {
      // The page keeps its place by itself: the one in the address was for opening it.
      queryParams: { ...filterParams(filter), at: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
