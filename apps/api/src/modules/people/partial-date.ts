const SHAPE = /^(?:(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?|--(\d{2})-(\d{2}))$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A leap year, so 29 February without a year is a real day. */
const LEAP_YEAR = 2000;

/** Whether the month, and the day in it, exist. */
function isReal(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * A date known in part: `1921`, `1921-03`, `1921-03-12`, or, if `yearless`, `--03-12`. Real, from
 * the year 1000 to tomorrow in UTC (today somewhere). Returned as it is; null if it is not one.
 */
export function parsePartialDate(
  value: unknown,
  { yearless, now = new Date() }: { yearless: boolean; now?: Date },
): string | null {
  const match = typeof value === 'string' ? SHAPE.exec(value) : null;
  if (!match) return null;
  const text = match[0];
  if (match[4] !== undefined) {
    return yearless && isReal(LEAP_YEAR, Number(match[4]), Number(match[5])) ? text : null;
  }
  const year = Number(match[1]);
  if (year < 1000 || !isReal(year, Number(match[2] ?? 1), Number(match[3] ?? 1))) return null;
  const latest = new Date(now.getTime() + DAY_MS).toISOString();
  return text <= latest.slice(0, text.length) ? text : null;
}

/** Whether `death` is before `birth`, as far as both are known: by the parts they share. */
export function endsBefore(death: string, birth: string): boolean {
  if (birth.startsWith('--')) return false;
  const known = Math.min(death.length, birth.length);
  return death.slice(0, known) < birth.slice(0, known);
}
