import { describe, expect, it } from 'vitest';
import { type ContactDraft, contactError, contactsOf, draftsOf } from './contact-draft';

const EN = { mobile: 'Mobile', home: 'Home', work: 'Work' };
const RU = { mobile: 'Мобильный', home: 'Дом', work: 'Работа' };
const draft = (change: Partial<ContactDraft>): ContactDraft => ({
  id: 1,
  kind: 'phone',
  value: '112',
  type: null,
  label: '',
  ...change,
});

describe('contactsOf', () => {
  it('a ready-made label goes as its type, in either language, picked or typed', () => {
    const of = (label: string, words: typeof EN) =>
      contactsOf([draft({ label })], words).contacts[0];
    expect(of(' mobile ', EN)).toMatchObject({ type: 'mobile', label: null });
    expect(of('Дом', RU)).toMatchObject({ type: 'home', label: null });
    expect(of('работа', RU)).toMatchObject({ type: 'work', label: null });
    expect(of('Дача', RU)).toMatchObject({ type: null, label: 'Дача' });
    expect(of('', RU)).toMatchObject({ type: null, label: null });
    expect(contactsOf([draft({ type: 'home' })], RU).contacts[0]).toMatchObject({ type: 'home' });
  });

  it('drops empty rows and remembers which row each contact came from', () => {
    const { contacts, rows } = contactsOf(
      [draft({ value: ' ' }), draft({ value: ' 112 ' }), draft({ value: '' }), draft({})],
      EN,
    );
    expect(contacts.map((c) => c.value)).toEqual(['112', '112']);
    expect(rows).toEqual([1, 3]);
  });

  it('a link without its beginning gets one', () => {
    const link = (value: string) =>
      contactsOf([draft({ kind: 'link', value })], EN).contacts[0]?.value;
    expect(link('vk.com/valya')).toBe('https://vk.com/valya');
    expect(link('http://example.com')).toBe('http://example.com');
    expect(link('javascript:alert(1)')).toBe('javascript:alert(1)');
  });

  it('gives back what the card had', () => {
    const contacts = [
      { kind: 'phone', value: '112', type: 'mobile', label: null },
      { kind: 'messenger', value: '@valya', type: null, label: 'Telegram' },
    ] as const;
    expect(contactsOf(draftsOf(contacts), RU).contacts).toEqual(contacts);
  });
});

describe('contactError', () => {
  it.each([
    ['phone', '12', 'phone'],
    ['phone', '112', null],
    ['phone', 'x'.repeat(48) + '112', 'long'],
    ['email', 'valya', 'email'],
    ['email', 'valya@example.com', null],
    ['link', 'valya', 'link'],
    ['link', 'not a link', 'link'],
    ['link', 'javascript:alert(1)', 'link'],
    ['link', 'ftp://example.com', 'link'],
    ['link', 'example.com', null],
    ['link', 'https://example.com', null],
    ['messenger', '@v', null],
    ['address', 'x'.repeat(501), 'long'],
    ['phone', '  ', null],
  ] as const)('%s %s: %s', (kind, value, error) =>
    expect(contactError(draft({ kind, value }))).toBe(
      error ? `people.contacts.errors.${error}` : null,
    ),
  );
});
