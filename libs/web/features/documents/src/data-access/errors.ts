/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(documents.errors.DOCUMENT_NOT_FOUND, documents.errors.PERSON_NOT_FOUND, documents.errors.TAG_NOT_FOUND, documents.errors.FORBIDDEN, documents.errors.INVALID_REQUEST, documents.errors.UNKNOWN)
 */
const KNOWN = new Set([
  'DOCUMENT_NOT_FOUND',
  'PERSON_NOT_FOUND',
  'TAG_NOT_FOUND',
  'FORBIDDEN',
  'INVALID_REQUEST',
]);

/** The code of an HTTP error (`{ code }` body), or UNKNOWN. */
export function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return 'UNKNOWN';
  const body = (error as { error?: { code?: unknown } }).error;
  return typeof body?.code === 'string' ? body.code : 'UNKNOWN';
}

/** The translation key for an error the documents screens show. */
export function errorKey(error: unknown): string {
  const code = codeOf(error);
  return `documents.errors.${KNOWN.has(code) ? code : 'UNKNOWN'}`;
}
