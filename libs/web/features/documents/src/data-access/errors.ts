/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(documents.errors.DOCUMENT_NOT_FOUND, documents.errors.PERSON_NOT_FOUND, documents.errors.PERSON_NAME_TAKEN, documents.errors.TAG_NOT_FOUND, documents.errors.FORBIDDEN, documents.errors.INVALID_REQUEST, documents.errors.UNKNOWN)
 * t(documents.errors.PAGES_CHANGED, documents.errors.NOT_FOUND, documents.errors.PAGE_NOT_SUPPORTED, documents.errors.PAGE_NOT_READY, documents.errors.TOO_MANY_PAGES)
 */
const KNOWN = new Set([
  'DOCUMENT_NOT_FOUND',
  'PERSON_NOT_FOUND',
  'PERSON_NAME_TAKEN',
  'TAG_NOT_FOUND',
  'FORBIDDEN',
  'INVALID_REQUEST',
  'PAGES_CHANGED',
  'NOT_FOUND',
  'PAGE_NOT_SUPPORTED',
  'PAGE_NOT_READY',
  'TOO_MANY_PAGES',
]);

/** The code of an HTTP error (`{ code }` body), or UNKNOWN. */
export function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return 'UNKNOWN';
  const body = (error as { error?: { code?: unknown } }).error;
  return typeof body?.code === 'string' ? body.code : 'UNKNOWN';
}

/** The params of an HTTP error (`{ params }` body): what its translation may need. */
export function paramsOf(error: unknown): Record<string, unknown> {
  const body = (error as { error?: { params?: unknown } } | null)?.error;
  return body?.params && typeof body.params === 'object' ? { ...body.params } : {};
}

/** The translation key for an error the documents screens show. */
export function errorKey(error: unknown): string {
  const code = codeOf(error);
  return `documents.errors.${KNOWN.has(code) ? code : 'UNKNOWN'}`;
}

/** Who already has the name, when a person could not be added or renamed (`PERSON_NAME_TAKEN`). */
export function takenPersonId(error: unknown): string | null {
  if (codeOf(error) !== 'PERSON_NAME_TAKEN') return null;
  const id = (error as { error?: { params?: { id?: unknown } } }).error?.params?.id;
  return typeof id === 'string' ? id : null;
}
