interface Names {
  surname: string | null;
  firstName: string | null;
  middleName: string | null;
}

/** The full name in the order of the language: surname first in Russian, last in English. */
export function fullName(p: Names, lang: string): string {
  const parts =
    lang === 'ru' ? [p.surname, p.firstName, p.middleName] : [p.firstName, p.middleName, p.surname];
  return parts.filter(Boolean).join(' ');
}

const yearOf = (date: string | null) => (date && !date.startsWith('--') ? date.slice(0, 4) : null);

/** `1948`, `1921 – 1944`, `… – 1944`, or nothing when no year is known. */
export function lifeYears(birth: string | null, death: string | null): string {
  const born = yearOf(birth);
  const died = yearOf(death);
  return died ? `${born ?? '…'} – ${died}` : (born ?? '');
}
