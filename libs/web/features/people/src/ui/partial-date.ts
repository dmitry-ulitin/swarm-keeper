/** Whichever of year, month and day a partial date has, in the words of the language. */
export function formatPartialDate(value: string, lang: string): string {
  const noYear = value.startsWith('--');
  // A leap year, so that February 29 without a year is a day.
  const [year, month, day] = (noYear ? `2000-${value.slice(2)}` : value).split('-');
  if (!month) return value;
  return new Intl.DateTimeFormat(lang, {
    ...(noYear ? {} : { year: 'numeric' }),
    month: 'long',
    ...(day ? { day: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${year}-${month}-${day ?? '01'}T00:00:00Z`));
}
