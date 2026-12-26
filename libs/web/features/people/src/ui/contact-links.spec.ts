import { describe, expect, it } from 'vitest';
import { contactHref } from './contact-links';

const phone = (value: string) => contactHref({ kind: 'phone', value });

describe('contactHref', () => {
  it.each([
    ['+7 (916) 123-45-67', 'tel:+79161234567'],
    ['8 916 123-45-67', 'tel:89161234567'],
    ['(495) 123-45-67', 'tel:4951234567'],
    ['моб. +7 916 123 45 67', 'tel:+79161234567'],
    // An extension is not part of the number.
    ['+7 495 123-45-67 доб. 12', 'tel:+74951234567'],
    ['+7 495 123-45-67, 12', 'tel:+74951234567'],
    ['112', 'tel:112'],
    ['1-a-2-b-3', 'tel:123'],
  ])('a phone %s: %s', (value, href) => expect(phone(value)).toBe(href));

  it('an email and a link lead somewhere, a messenger and an address do not', () => {
    expect(contactHref({ kind: 'email', value: 'valya@example.com' })).toBe(
      'mailto:valya@example.com',
    );
    // What would start the letter's headers stays a part of the address.
    expect(contactHref({ kind: 'email', value: 'a?bcc=b@example.com' })).toBe(
      'mailto:a%3Fbcc%3Db@example.com',
    );
    expect(contactHref({ kind: 'link', value: 'https://example.com/x' })).toBe(
      'https://example.com/x',
    );
    expect(contactHref({ kind: 'messenger', value: '@valya' })).toBeNull();
    expect(contactHref({ kind: 'address', value: 'Москва' })).toBeNull();
  });
});
