import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PersonAvatar, backgroundOf, initialsOf } from './person-avatar';

describe('initialsOf', () => {
  it.each([
    ['Бабушка Валя', 'БВ'],
    ['Иван Петров (1921)', 'ИП'],
    ['мария', 'М'],
    ['Анна Мария Иванова', 'АМ'],
    ['(дядя) Коля', 'К'],
    ['42', '4'],
  ])('%s: %s', (name, initials) => expect(initialsOf(name)).toBe(initials));
});

describe('backgroundOf', () => {
  it('is the same for the same person, and all three are used', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `01a2b2df-57ae-78aa-99a2-22cfb2adb4${i + 10}`);
    expect(new Set(ids.map(backgroundOf))).toEqual(new Set([0, 1, 2]));
    expect(ids.map(backgroundOf)).toEqual(ids.map(backgroundOf));
  });
});

describe('PersonAvatar', () => {
  it('shows the initials to the eye only: the name stands beside it', async () => {
    const fixture = TestBed.createComponent(PersonAvatar);
    fixture.componentRef.setInput('personId', 'p1');
    fixture.componentRef.setInput('name', 'Бабушка Валя');
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent?.trim()).toBe('БВ');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.className).toContain(`tone-${backgroundOf('p1')}`);
  });
});
