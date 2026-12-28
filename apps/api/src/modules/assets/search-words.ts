/** Words of a query, at most. */
export const MAX_WORDS = 8;

/**
 * The words of a search: runs of letters and digits (anything else separates them, so no query
 * syntax gets through), lower-cased, `ё` as `е`, two characters or more, the first 8.
 */
export function searchWords(q: string): string[] {
  return (
    q
      .toLowerCase()
      .replaceAll('ё', 'е')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((w) => w.length >= 2)
    .slice(0, MAX_WORDS);
}
