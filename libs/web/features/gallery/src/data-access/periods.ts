import type { TimelineMonth } from '@swarm-keeper/api-client';

/** A year (`YYYY`) or a month (`YYYY-MM`) of the archive, and how much it holds. */
export interface Period {
  key: string;
  photos: number;
  videos: number;
}

export interface Year extends Period {
  /** In the order they were given: newest first. */
  months: Period[];
}

/** The years of a summary with their months, newest first as the summary is. */
export function yearsOf(months: readonly TimelineMonth[]): Year[] {
  const years = new Map<string, Year>();
  for (const { month, photos, videos } of months) {
    const key = month.slice(0, 4);
    const year = years.get(key) ?? { key, photos: 0, videos: 0, months: [] };
    year.photos += photos;
    year.videos += videos;
    year.months.push({ key: month, photos, videos });
    years.set(key, year);
  }
  return [...years.values()];
}

/**
 * Where to go for `key` among periods listed newest first: the same period (a year is met by its
 * newest month, a month by its year), else the nearest older one, else the oldest there is.
 */
export function nearestPeriod(keys: readonly string[], key: string): string | null {
  return (
    keys.find((one) => one.startsWith(key) || key.startsWith(one)) ??
    keys.find((one) => one < key) ??
    keys.at(-1) ??
    null
  );
}
