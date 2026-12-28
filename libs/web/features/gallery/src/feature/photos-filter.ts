import {
  DestroyRef,
  type Signal,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationStart, Router } from '@angular/router';
import { AppearanceService, AuthService, PeopleApi, TagsApi } from '@swarm-keeper/web-core';
import { sameTag } from '@swarm-keeper/web-ui';
import {
  type ChoiceKey,
  FILTER_SECTIONS,
  MAX_FILTER_TAGS,
  MAX_PEOPLE,
  MapApi,
  type MapPlace,
  NO_FILTER,
  type Person,
  type TimelineFilter,
  activeConditions,
  filterParams,
  parseFilter,
  placeTitle,
  withoutPlace,
  sameFilter,
  searchText,
} from '../data-access';
import type { Condition, ConditionChange, Level, PeopleChoice, TagsChoice } from '../ui';
import { MAP_STEP } from './map-address';

/** Where each level of the photos page lives. */
export const LEVEL_PATH: Record<Level, string> = {
  years: '/years',
  months: '/months',
  all: '/',
  map: '/map',
};

/** Typing settles this long before photos are searched for. */
export const SEARCH_MS = 300;

/**
 * The filter and the search of the photos page, on whichever level it is. The address holds it: it survives a
 * reload, and the viewer goes by the same. Create it in the page's injection context.
 */
export class PhotosFilter {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly api = inject(PeopleApi);
  private readonly tagsApi = inject(TagsApi);
  private readonly mapApi = inject(MapApi);
  private readonly lang = inject(AppearanceService).lang;
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  readonly value = computed<TimelineFilter>(
    () => parseFilter(this.params(), this.auth.personal()),
    { equal: sameFilter },
  );
  /** What was asked for last: the address follows a moment later, and two presses may be faster. */
  private readonly asked = linkedSignal(() => this.value());
  /** Something typed is not searched for yet. */
  private waiting: ReturnType<typeof setTimeout> | undefined;
  /** What is in the search field: follows the address, but never overwrites what is being typed. */
  private readonly typed = linkedSignal<string, string>({
    source: () => this.value().q,
    computation: (q, before) =>
      before && (this.waiting !== undefined || searchText(before.value) === q) ? before.value : q,
  });
  readonly text = this.typed.asReadonly();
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
  /** The place of the filter as last read, and which it is. */
  private readonly knownPlace = signal<{ cells: string; place: MapPlace } | null>(null);
  /** On the map the place is what is open there, and not a condition. */
  private readonly listed = computed(() =>
    this.level() === 'map' ? withoutPlace(this.value()) : this.value(),
  );
  /** The conditions that are on, with the names of people, tags and the place. */
  readonly conditions = computed<Condition[]>(() => {
    const known = this.known();
    return activeConditions(this.listed()).map((condition) => {
      if (condition.key === 'tag') {
        const tag = this.knownTags()?.find(({ name }) => sameTag(name, condition.value));
        return { ...condition, label: tag?.name ?? condition.value };
      }
      if (condition.key === 'place') return { ...condition, ...this.calledPlace(condition.value) };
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
    // Somebody goes elsewhere, maybe to a photo found before: a late search would bring them back.
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (!(event instanceof NavigationStart) || this.waiting === undefined) return;
      if (this.router.currentNavigation()?.extras.info === MAP_STEP) return;
      this.stopWaiting();
      this.typed.set(this.value().q);
    });
    inject(DestroyRef).onDestroy(() => this.stopWaiting());
    // Somebody in the address needs a name.
    effect(() => {
      if (this.value().person.length === 0) return;
      untracked(() => {
        if (!this.known() && this.auth.activeFamily()) void this.readPeople();
      });
    });
    // So does a place.
    const place = computed(() => this.listed().place);
    effect(() => {
      const cells = place();
      if (cells === null || cells === 'none') return;
      untracked(() => {
        if (this.knownPlace()?.cells !== cells) void this.readPlace(cells);
      });
    });
  }

  /**
   * The name of a place, or what is said instead of one; nothing while it is not known.
   * t(gallery.map.several, gallery.map.unnamed)
   */
  private calledPlace(cells: string): Pick<Condition, 'label' | 'called'> {
    const known = this.knownPlace();
    if (known?.cells !== cells) return {};
    const { title, towns } = placeTitle(known.place, this.lang());
    if (title !== null) return { label: title };
    return { called: towns.length > 0 ? 'gallery.map.several' : 'gallery.map.unnamed' };
  }

  /** Without its name the condition is just "Place", and can still be taken off. */
  private async readPlace(cells: string): Promise<void> {
    const place = await this.mapApi.place(cells).catch(() => null);
    if (place && this.value().place === cells) this.knownPlace.set({ cells, place });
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
    else if (key === 'place') this.go({ ...this.asked(), place: null });
    else this.change({ key, value: null });
  }

  /** Takes all the conditions off; the search stays, and so does what is open on the map. */
  clear(): void {
    this.go({ ...this.nothing(), q: this.asked().q });
  }

  /** Something was typed in the search field: searched for once typing rests. */
  type(text: string): void {
    this.typed.set(text);
    this.stopWaiting();
    this.waiting = setTimeout(() => this.searchNow(), SEARCH_MS);
  }

  /** Searches for what is in the field, unless that is what is shown. */
  searchNow(): void {
    this.stopWaiting();
    const q = searchText(this.typed());
    if (q !== this.asked().q) this.go({ ...this.asked(), q });
  }

  /** Takes the search off; the conditions stay. */
  clearSearch(): void {
    this.typed.set('');
    this.searchNow();
  }

  clearAll(): void {
    this.stopWaiting();
    this.typed.set('');
    this.go(this.nothing());
  }

  private nothing(): TimelineFilter {
    return { ...NO_FILTER, place: this.level() === 'map' ? this.asked().place : null };
  }

  private stopWaiting(): void {
    clearTimeout(this.waiting);
    this.waiting = undefined;
  }

  private go(asked: TimelineFilter): void {
    let filter = asked;
    if (this.waiting !== undefined) {
      this.stopWaiting();
      filter = { ...asked, q: searchText(this.typed()) };
    }
    this.asked.set(filter);
    void this.router.navigate([LEVEL_PATH[this.level()]], {
      // The page keeps its place by itself: the one in the address was for opening it. The map
      // has none, and keeps it for the others.
      queryParams: { ...filterParams(filter), ...(this.level() !== 'map' && { at: null }) },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
