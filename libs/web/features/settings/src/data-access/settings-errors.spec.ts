import { describe, expect, it } from 'vitest';
import { errorKey } from './settings-errors';

describe('errorKey', () => {
  it('TOTP_ALREADY_ENABLED has its own text', () => {
    expect(errorKey('TOTP_ALREADY_ENABLED')).toBe('errors.auth.TOTP_ALREADY_ENABLED');
  });

  it('an unknown code falls back', () => {
    expect(errorKey('WHAT')).toBe('errors.auth.UNKNOWN');
  });
});
