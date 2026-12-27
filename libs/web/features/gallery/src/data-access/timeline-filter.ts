/**
 * The conditions of the photos page's filter: the one place that knows them. The address, the
 * requests, the panel and the row of conditions follow from it; a new condition starts here.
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
}

/** The most people the server takes at once. */
export const MAX_PEOPLE = 10;

export type FilterKey = keyof TimelineFilter;
/** The conditions with a few fixed values, at most one of which is on. */
export type ChoiceKey = Exclude<FilterKey, 'person'>;

export const NO_FILTER: TimelineFilter = {
  favorite: null,
  show: null,
  uploaded: null,
  kind: null,
  person: [],
};

/**
 * The panel's sections of fixed choices, in order; the people come after them. `uploaders`: of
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
  const choices = Object.fromEntries(known) as unknown as Pick<TimelineFilter, ChoiceKey>;
  return { ...choices, person: parsePeople(params.getAll('person')) };
}

/** Whether both ask for the same, whatever conditions there are. */
export function sameFilter(a: TimelineFilter, b: TimelineFilter): boolean {
  return (
    FILTER_SECTIONS.every(({ key }) => a[key] === b[key]) &&
    a.person.length === b.person.length &&
    allNamed(a.person, b.person)
  );
}

/** Whether all the people `asked` for are among `named`. */
export function allNamed(asked: readonly string[], named: readonly string[]): boolean {
  return asked.every((id) => named.includes(id));
}

/** For the router's `queryParams`: null takes a parameter away. */
export function filterParams(filter: TimelineFilter): Record<FilterKey, string | null> {
  return { ...filter, person: filter.person.join(',') || null };
}

/** The conditions that are on, in the panel's order. */
export function activeConditions(filter: TimelineFilter): { key: FilterKey; value: string }[] {
  const choices = FILTER_SECTIONS.flatMap(({ key }) => {
    const value = filter[key];
    return value === null ? [] : [{ key, value }];
  });
  return [...choices, ...filter.person.map((value) => ({ key: 'person' as const, value }))];
}

/** What the timeline's requests carry (`/timeline`, its summary, the viewer's neighbours). */
export interface FilterQuery {
  favorite?: true;
  owner?: 'me';
  visibility?: 'private';
  uploadedAfter?: string;
  kind?: 'photo' | 'video';
  /** Sent as a repeated parameter. */
  person?: readonly string[];
}

export function filterQuery(
  { favorite, show, uploaded, kind, person }: TimelineFilter,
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
  };
}
