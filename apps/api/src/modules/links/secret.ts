import { randomBytes } from 'node:crypto';

const SECRET = /^[A-Za-z0-9_-]{32}$/;

/**
 * What a link to an album is known by: 24 random bytes. It never goes into a log or an error. One
 * that ends in `-` or `_` is drawn again: some chats leave such a sign out of a link.
 */
export function newSecret(): string {
  for (;;) {
    const secret = randomBytes(24).toString('base64url');
    if (/[A-Za-z0-9]$/.test(secret)) return secret;
  }
}

export const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && SECRET.test(value);
