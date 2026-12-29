import { isCells } from './place-cells';

/**
 * What the photos page leaves of the archive: the conditions of its filter, and its search. The
 * one place that knows them: the address, the requests, the panel and the row of conditions follow
 * from it; a new condition starts here.
 */
export interface TimelineFilter {
  /** Only the caller's own favorites. */
  favorite: 'yes' | null;
  /** `mine`: what the caller uploaded; `private`: what only they see. */
  show: 'mine' | 'private' | null;
  /** Uploaded in the last 24 hours, 7 or 30 days. */
  uploaded: 'day' | 'week' | 'month' | null;
  kind: 'photo' | 'video' | null;
  /** Photos with all of these people on them (ids, in the order they were picked); none: any. */
  person: readonly string[];
  /** Photos and videos with all of these tags (names, in the order they were picked); none: any. */
  tag: readonly string[];
  /** Taken at this place of the map (cells of its grid); `none`: without a place. */
  place: string | null;
  /** What was typed in the search; '': nothing. Not a condition of the panel's. */
  q: string;
}

/** The most people, and the most tags, the server takes at once. */
export const MAX_PEOPLE = 10;
export const MAX_FILTER_TAGS = 10;
/** The longest tag there can be. */
const MAX_TAG = 100;
/** The longest search the server takes. */
export const MAX_SEARCH = 100;

export type FilterKey = Exclude<keyof TimelineFilter, 'q'>;
/** The conditions with a few fixed values, at most one of which is on. */
export type ChoiceKey = Exclude<FilterKey, 'person' | 'tag' | 'place'>;

export const NO_FILTER: TimelineFilter = {
  favorite: null,
  show: null,
  uploaded: null,
  kind: null,
  person: [],
  tag: [],
  place: null,
  q: '',
};

/**
 * The panel's sections of fixed choices, in order; the people and the tags come after them. `uploaders`: of
 * use only to who may upload. `family`: only with others in the family.
 */
export const FILTER_SECTIONS: readonly {
  key: ChoiceKey;
  values: readonly string[];
  uploaders?: true;
  family?: true;
}[] = [
  { key: 'favorite', values: ['yes'] },
  { key: 'show', values: ['mine', 'private'], uploaders: true, family: true },
  { key: 'uploaded', values: ['day', 'week', 'month'] },
  { key: 'kind', values: ['photo', 'video'] },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = { day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `person=<id>,<id>`; a link may also repeat the parameter. */
function parsePeople(values: readonly string[]): string[] {
  const ids = values.flatMap((value) => value.split(',')).map((id) => id.trim().toLowerCase());
  return [...new Set(ids.filter((id) => UUID.test(id)))].slice(0, MAX_PEOPLE);
}

const lower = (tag: string) => tag.toLowerCase();

/** `tag=<name>&tag=<name>`: a name may have a comma. What the server would refuse is left out. */
function parseTags(values: readonly string[]): string[] {
  const tags = new Map<string, string>();
  for (const value of values) {
    const tag = value.trim();
    if (!tag || tag.length > MAX_TAG || tag.includes('\0') || tags.has(lower(tag))) continue;
    tags.set(lower(tag), tag);
  }
  return [...tags.values()].slice(0, MAX_FILTER_TAGS);
}

/** What of a typed text is searched for. */
export function searchText(text: string): string {
  return text.replaceAll('\0', '').trim().slice(0, MAX_SEARCH).trim();
}

/**
 * The filter an address asks for; what it does not know is ignored, and so is what a personal
 * archive has no use for.
 */
export function parseFilter(
  params: { get(name: string): string | null; getAll(name: string): string[] },
  personal = false,
): TimelineFilter {
  const known = FILTER_SECTIONS.map(({ key, values, family }) => {
    const value = personal && family ? null : params.get(key);
    return [key, value !== null && values.includes(value) ? value : null];
  });
  const place = params.get('place');
  const choices = Object.fromEntries(known) as unknown as Pick<TimelineFilter, ChoiceKey>;
  return {
    ...choices,
    person: parsePeople(params.getAll('person')),
    tag: parseTags(params.getAll('tag')),
    place: place !== null && (place === 'none' || isCells(place)) ? place : null,
    q: searchText(params.get('q') ?? ''),
  };
}

/** Whether both ask for the same, whatever conditions there are. */
export function sameFilter(a: TimelineFilter, b: TimelineFilter): boolean {
  return (
    FILTER_SECTIONS.every(({ key }) => a[key] === b[key]) &&
    a.person.length === b.person.length &&
    allNamed(a.person, b.person) &&
    a.tag.length === b.tag.length &&
    allTagged(a.tag, b.tag) &&
    a.place === b.place &&
    a.q === b.q
  );
}

/** Whether all the people `asked` for are among `named`. */
export function allNamed(asked: readonly string[], named: readonly string[]): boolean {
  return asked.every((id) => named.includes(id));
}

/** Whether all the tags `asked` for are among `has`, in any case. */
export function allTagged(asked: readonly string[], has: readonly string[]): boolean {
  const tags = new Set(has.map(lower));
  return asked.every((tag) => tags.has(lower(tag)));
}

/** For the router's `queryParams`: null takes a parameter away, a list repeats it. */
export function filterParams(
  filter: TimelineFilter,
): Record<keyof TimelineFilter, string | string[] | null> {
  return {
    ...filter,
    person: filter.person.join(',') || null,
    tag: filter.tag.length > 0 ? [...filter.tag] : null,
    q: filter.q || null,
  };
}

/** The conditions that are on, in the panel's order. */
export function activeConditions(filter: TimelineFilter): { key: FilterKey; value: string }[] {
  const choices = FILTER_SECTIONS.flatMap(({ key }) => {
    const value = filter[key];
    return value === null ? [] : [{ key, value }];
  });
  return [
    ...choices,
    ...filter.person.map((value) => ({ key: 'person' as const, value })),
    ...filter.tag.map((value) => ({ key: 'tag' as const, value })),
    ...(filter.place === null ? [] : [{ key: 'place' as const, value: filter.place }]),
  ];
}

/** The same without its place: what the map asks for, where the place is what is open on it. */
export function withoutPlace(filter: TimelineFilter): TimelineFilter {
  return { ...filter, place: null };
}

/** Whether it may leave something out: a condition is on, or something is searched for. */
export function narrows(filter: TimelineFilter): boolean {
  return filter.q !== '' || activeConditions(filter).length > 0;
}

/** What the timeline's requests carry (`/timeline`, its summary, the viewer's neighbours). */
export interface FilterQuery {
  favorite?: true;
  owner?: 'me';
  visibility?: 'private';
  uploadedAfter?: string;
  kind?: 'photo' | 'video';
  /** Sent as a repeated parameter, as the tags are. */
  person?: readonly string[];
  tag?: readonly string[];
  place?: string;
  q?: string;
}

export function filterQuery(
  { favorite, show, uploaded, kind, person, tag, place, q }: TimelineFilter,
  now: Date,
): FilterQuery {
  return {
    ...(favorite && { favorite: true }),
    ...(show === 'mine' && { owner: 'me' }),
    ...(show === 'private' && { visibility: 'private' }),
    ...(uploaded && {
      uploadedAfter: new Date(now.getTime() - PERIODS[uploaded]).toISOString(),
    }),
    ...(kind && { kind }),
    ...(person.length > 0 && { person }),
    ...(tag.length > 0 && { tag }),
    ...(place && { place }),
    ...(q && { q }),
  };
}
