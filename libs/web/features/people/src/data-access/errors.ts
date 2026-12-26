/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(people.errors.PERSON_NOT_FOUND, people.errors.PERSON_NAME_TAKEN, people.errors.PERSON_CHANGED, people.errors.PERSON_IS_MEMBER, people.errors.NOT_FOUND, people.errors.FORBIDDEN, people.errors.INVALID_REQUEST, people.errors.UNKNOWN)
 */
const KNOWN = new Set([
  'PERSON_NOT_FOUND',
  'PERSON_NAME_TAKEN',
  'PERSON_CHANGED',
  'PERSON_IS_MEMBER',
  'NOT_FOUND',
  'FORBIDDEN',
  'INVALID_REQUEST',
]);

/** The code of an HTTP error (`{ code }` body), or UNKNOWN. */
export function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return 'UNKNOWN';
  const body = (error as { error?: { code?: unknown } }).error;
  return typeof body?.code === 'string' ? body.code : 'UNKNOWN';
}

/** What the error is about (`{ params }` of its body). */
export function paramsOf(error: unknown): Record<string, unknown> {
  const params = (error as { error?: { params?: unknown } } | null)?.error?.params;
  return params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
}

/** The translation key for an error the people screens show. */
export function errorKey(error: unknown): string {
  const code = codeOf(error);
  return `people.errors.${KNOWN.has(code) ? code : 'UNKNOWN'}`;
}
