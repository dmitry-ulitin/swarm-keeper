/** A month on the scale; months come newest first. */
export interface ScaleMonth {
  /** `YYYY-MM`. */
  month: string;
  photos: number;
  videos: number;
}

/** Where years and months are on the scale, in px from its top. */
export interface ScaleGeometry {
  years: { year: string; top: number; height: number; label: boolean }[];
  /** In the order they were given. */
  months: { month: string; top: number; height: number; tick: boolean }[];
  height: number;
}

/** A month needs this much room for its tick to mean something. */
const MIN_TICK = 6;

const weight = (month: ScaleMonth) => Math.max(month.photos + month.videos, 1);

/**
 * The scale of the archive: a year is as long as it has photos, but never shorter than its label
 * (`minYear`), or years with a dozen scans could not be hit. When there are more years than labels
 * fit, all are equally long and the labels that would overlap are left out.
 */
export function scaleGeometry(
  months: readonly ScaleMonth[],
  height: number,
  minYear: number,
): ScaleGeometry {
  const totals = new Map<string, number>();
  for (const month of months) {
    const year = month.month.slice(0, 4);
    totals.set(year, (totals.get(year) ?? 0) + weight(month));
  }
  const all = [...totals.values()].reduce((sum, total) => sum + total, 0);
  const least = Math.min(minYear, height / (totals.size || 1));
  const free = height - least * totals.size;

  const years: ScaleGeometry['years'] = [];
  let top = 0;
  let labelEnd = 0;
  for (const [year, total] of totals) {
    const size = least + (free * total) / all;
    const label = top >= labelEnd && (years.length === 0 || top + minYear <= height + 0.01);
    if (label) labelEnd = top + minYear;
    years.push({ year, top, height: size, label });
    top += size;
  }

  const labels = years.filter((year) => year.label).map((year) => year.top);
  const byYear = new Map(years.map((year) => [year.year, { ...year, used: 0 }]));
  return {
    years,
    height,
    months: months.map((month) => {
      const year = byYear.get(month.month.slice(0, 4))!;
      const size = (year.height * weight(month)) / totals.get(year.year)!;
      const start = year.top + year.used;
      year.used += size;
      const clear = labels.every((label) => start >= label + minYear || start + MIN_TICK <= label);
      return { month: month.month, top: start, height: size, tick: size >= MIN_TICK && clear };
    }),
  };
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), Math.max(max, 0));

/** The month at `y`, and how far into it. */
export function scaleAt(g: ScaleGeometry, y: number): { index: number; part: number } {
  if (y <= 0 || g.months.length === 0) return { index: 0, part: 0 };
  const index = g.months.findIndex((month) => y < month.top + month.height);
  if (index === -1 || y >= g.height) return { index: g.months.length - 1, part: 1 };
  const month = g.months[index]!;
  return { index, part: clamp((y - month.top) / month.height, 1) };
}

export function scaleTop(g: ScaleGeometry, place: { index: number; part: number }): number {
  const month = g.months[clamp(place.index, g.months.length - 1)];
  return month ? month.top + clamp(place.part, 1) * month.height : 0;
}
