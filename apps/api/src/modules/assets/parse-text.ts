import { BadRequestException } from '@nestjs/common';

const NUL = '\u0000';

/**
 * A trimmed text of 1 to `max` characters, else INVALID_REQUEST for `field`. PostgreSQL cannot
 * store a NUL character, so a text with one is refused too.
 */
export function parseText(value: unknown, max: number, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0 || text.length > max || text.includes(NUL)) {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });
  }
  return text;
}
