import { randomBytes } from 'node:crypto';

const SECRET = /^[A-Za-z0-9_-]{32}$/;

/** What a link to an album is known by: 24 random bytes. It never goes into a log or an error. */
export const newSecret = (): string => randomBytes(24).toString('base64url');

export const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && SECRET.test(value);
