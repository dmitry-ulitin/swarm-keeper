/**
 * The conditions of the photos page's filter: the one place that knows them. The address, the
 * requests, the panel and the row of conditions follow from it; a new condition starts here.
 */
export interface TimelineFilter {
  /** `mine`: what the caller uploaded; `private`: what only they see. */
  show: 'mine' | 'private' | null;
  /** Uploaded in the last 24 hours, 7 or 30 days. */
  uploaded: 'day' | 'week' | 'month' | null;
  kind: 'photo' | 'video' | null;
}

export type FilterKey = keyof TimelineFilter;

export const NO_FILTER: TimelineFilter = { show: null, uploaded: null, kind: null };

/** The panel's sections in order. `uploaders`: of use only to who may upload. */
export const FILTER_SECTIONS: readonly {
  key: FilterKey;
  values: readonly string[];
  uploaders?: true;
}[] = [
  { key: 'show', values: ['mine', 'private'], uploaders: true },
  { key: 'uploaded', values: ['day', 'week', 'month'] },
  { key: 'kind', values: ['photo', 'video'] },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = { day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS };

/** The filter an address asks for; what it does not know is ignored. */
export function parseFilter(params: { get(name: string): string | null }): TimelineFilter {
  const known = FILTER_SECTIONS.map(({ key, values }) => {
    const value = params.get(key);
    return [key, value !== null && values.includes(value) ? value : null];
  });
  return Object.fromEntries(known) as unknown as TimelineFilter;
}

/** For the router's `queryParams`: null takes a parameter away. */
export function filterParams(filter: TimelineFilter): Record<FilterKey, string | null> {
  return { ...filter };
}

/** The conditions that are on, in the panel's order. */
export function activeConditions(filter: TimelineFilter): { key: FilterKey; value: string }[] {
  return FILTER_SECTIONS.flatMap(({ key }) => {
    const value = filter[key];
    return value === null ? [] : [{ key, value }];
  });
}

/** What the timeline's requests carry (`/timeline`, its summary, the viewer's neighbours). */
export interface FilterQuery {
  owner?: 'me';
  visibility?: 'private';
  uploadedAfter?: string;
  kind?: 'photo' | 'video';
}

export function filterQuery({ show, uploaded, kind }: TimelineFilter, now: Date): FilterQuery {
  return {
    ...(show === 'mine' && { owner: 'me' }),
    ...(show === 'private' && { visibility: 'private' }),
    ...(uploaded && {
      uploadedAfter: new Date(now.getTime() - PERIODS[uploaded]).toISOString(),
    }),
    ...(kind && { kind }),
  };
}
