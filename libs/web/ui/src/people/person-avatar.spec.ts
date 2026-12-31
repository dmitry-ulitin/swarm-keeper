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
  async function render(o: { faceId?: string | null; size?: 'control' | 'large' } = {}) {
    const fixture = TestBed.createComponent(PersonAvatar);
    const set = async (name: string, value: unknown) => {
      fixture.componentRef.setInput(name, value);
      await fixture.whenStable();
    };
    fixture.componentRef.setInput('name', 'Бабушка Валя');
    for (const [name, value] of Object.entries(o)) fixture.componentRef.setInput(name, value);
    await set('personId', 'p1');
    const el = fixture.nativeElement as HTMLElement;
    const img = () => el.querySelector('img');
    const fail = async () => {
      img()!.dispatchEvent(new Event('error'));
      await fixture.whenStable();
    };
    return { el, img, fail, set };
  }

  it('shows the initials to the eye only: the name stands beside it', async () => {
    const { el, img } = await render();
    expect(el.textContent?.trim()).toBe('БВ');
    expect(img()).toBeNull();
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.className).toContain(`tone-${backgroundOf('p1')}`);
  });

  it('shows the face when there is one, and the initials when it does not load', async () => {
    const { el, img, fail } = await render({ faceId: 'f1' });
    expect(img()?.getAttribute('src')).toBe('/api/v1/faces/f1/picture');
    expect(img()?.getAttribute('alt')).toBe('');
    await fail();
    expect(img()).toBeNull();
    expect(el.textContent?.trim()).toBe('БВ');
  });

  it('keeps its picture while another face loads', async () => {
    const { img, set } = await render({ faceId: 'f1' });
    const shown = img();
    await set('faceId', 'f2');
    // The browser shows the old picture in the same element until the new one is there.
    expect(img()).toBe(shown);
    expect(img()?.getAttribute('src')).toBe('/api/v1/faces/f2/picture');
  });

  it('asks for the face anew once its photo was turned, also when it had not loaded', async () => {
    const { img, fail, set } = await render({ faceId: 'f1' });
    await fail();
    await set('faceVersion', 1);
    expect(img()?.getAttribute('src')).toBe('/api/v1/faces/f1/picture?v=1');
  });

  it('never shows the face of one person under the name of another', async () => {
    const { img, set } = await render({ faceId: 'f1' });
    const shown = img();
    await set('personId', 'p2');
    expect(img()).not.toBe(shown);
  });

  it('forgets that a face did not load once there is another', async () => {
    const { img, fail, set } = await render({ faceId: 'f1' });
    await fail();
    await set('faceId', 'f2');
    expect(img()?.getAttribute('src')).toBe('/api/v1/faces/f2/picture');
    await set('faceId', null);
    expect(img()).toBeNull();
  });

  it('comes in two sizes', async () => {
    const { el, set } = await render();
    expect(el.classList.contains('large')).toBe(false);
    await set('size', 'large');
    expect(el.classList.contains('large')).toBe(true);
  });
});
