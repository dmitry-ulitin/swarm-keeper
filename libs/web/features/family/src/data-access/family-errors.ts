/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(errors.auth.USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION, errors.auth.USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION, errors.auth.YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE, errors.auth.SINGLE_ROLE_REQUIRED, errors.auth.TWO_FACTOR_REQUIRED, errors.auth.TOO_MANY_REQUESTS, errors.auth.LAST_OWNER, errors.auth.CANNOT_MANAGE_SELF, errors.auth.FORBIDDEN, errors.auth.UNKNOWN, family.errors.PERSON_NOT_FREE)
 */
const KNOWN = new Set([
  'USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION',
  'USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION',
  'YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE',
  'SINGLE_ROLE_REQUIRED',
  'TWO_FACTOR_REQUIRED',
  'TOO_MANY_REQUESTS',
  'LAST_OWNER',
  'CANNOT_MANAGE_SELF',
  'FORBIDDEN',
]);

/** The translation key for an error code on the family screens. */
export function errorKey(code: string | null | undefined): string {
  if (code === 'PERSON_NOT_FREE') return 'family.errors.PERSON_NOT_FREE';
  return `errors.auth.${code && KNOWN.has(code) ? code : 'UNKNOWN'}`;
}

/** The code of an error thrown by AuthService (`code`) or HttpClient (`error.code`). */
export function codeOf(error: unknown): string {
  if (!error || typeof error !== 'object') return 'UNKNOWN';
  const own = (error as { code?: unknown }).code;
  if (typeof own === 'string') return own;
  const body = (error as { error?: { code?: unknown } }).error;
  return typeof body?.code === 'string' ? body.code : 'UNKNOWN';
}
