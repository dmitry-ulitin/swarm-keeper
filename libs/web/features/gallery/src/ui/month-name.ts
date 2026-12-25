const capitalised = (text: string, lang: string) =>
  text.charAt(0).toLocaleUpperCase(lang) + text.slice(1);

/** `YYYY-MM` as "March 2024", "Март 2024": month and year only, the first letter capitalised. */
export function monthName(month: string, lang: string): string {
  const [year, number] = month.split('-').map(Number);
  // Date.UTC reads years below 100 as 19xx.
  const date = new Date(Date.UTC(2000, number! - 1, 1));
  date.setUTCFullYear(year!);
  const text = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .formatToParts(date)
    .filter((part) => part.type === 'month' || part.type === 'year')
    .map((part) => part.value)
    .join(' ');
  return capitalised(text, lang);
}

/** `YYYY-MM` as "March", "Март": where the year stands above it. */
export function monthOnly(month: string, lang: string): string {
  const date = new Date(Date.UTC(2000, Number(month.slice(5)) - 1, 1));
  // On its own, not "марта".
  const text = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(date);
  return capitalised(text, lang);
}
