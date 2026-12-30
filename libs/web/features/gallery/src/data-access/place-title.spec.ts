import { describe, expect, it } from 'vitest';
import type { MapPlace } from './map-api';
import { placeLine, placeTitle } from './place-title';

const both = (en: string, ru: string) => ({ en, ru });
const VARENNA = both('Varenna', 'Варенна');
const LOMBARDY = both('Lombardy', 'Ломбардия');
const ITALY = both('Italy', 'Италия');
const MOSCOW = both('Moscow', 'Москва');
const RUSSIA = both('Russia', 'Россия');

const place = (known: Partial<MapPlace>): MapPlace => ({
  ...{ count: 48, town: null, region: null, country: null },
  ...{ towns: [], otherTowns: 0, bounds: null },
  ...known,
});
const towns = [both('Como', 'Комо'), VARENNA, both('Lecco', 'Лекко')].map((name) => ({
  ...{ name, count: 3 },
}));

describe('placeTitle', () => {
  it('is the town, with where it is', () => {
    const lake = place({ town: VARENNA, region: LOMBARDY, country: ITALY, towns });
    const none = { towns: [], others: 0 };
    expect(placeTitle(lake, 'en')).toEqual({ title: 'Varenna', under: 'Lombardy, Italy', ...none });
    expect(placeTitle(lake, 'ru')).toEqual({
      ...{ title: 'Варенна', under: 'Ломбардия, Италия' },
      ...none,
    });
  });

  it('is the region or the country, with the towns', () => {
    const region = place({ region: LOMBARDY, country: ITALY, towns, otherTowns: 1 });
    const names = { towns: ['Como', 'Varenna', 'Lecco'], others: 1 };
    expect(placeTitle(region, 'en')).toEqual({ title: 'Lombardy', under: 'Italy', ...names });
    const country = place({ country: ITALY, towns, otherTowns: 1 });
    expect(placeTitle(country, 'en')).toEqual({ title: 'Italy', under: '', ...names });
  });

  it('has no title without a shared name, and nothing at all without names', () => {
    expect(placeTitle(place({ towns }), 'ru')).toMatchObject({
      ...{ title: null, under: '', towns: ['Комо', 'Варенна', 'Лекко'] },
    });
    expect(placeTitle(place({}), 'en')).toEqual({ title: null, under: '', towns: [], others: 0 });
  });

  it('does not say a name twice', () => {
    const city = place({ town: MOSCOW, region: MOSCOW, country: RUSSIA });
    expect(placeTitle(city, 'en')).toMatchObject({ title: 'Moscow', under: 'Russia' });
  });
});

describe('placeLine', () => {
  const at = { latitude: 55.75, longitude: -37.62, cell: '24.1.1', byHand: false };
  const nowhere = { town: null, region: null, country: null };

  it('is the names from the narrowest, each once', () => {
    const lake = { ...at, town: VARENNA, region: LOMBARDY, country: ITALY };
    expect(placeLine(lake, 'en')).toBe('Varenna, Lombardy, Italy');
    expect(placeLine(lake, 'ru')).toBe('Варенна, Ломбардия, Италия');
    expect(placeLine({ ...at, town: MOSCOW, region: MOSCOW, country: RUSSIA }, 'en')).toBe(
      'Moscow, Russia',
    );
    expect(placeLine({ ...at, ...nowhere, country: ITALY }, 'en')).toBe('Italy');
  });

  it('is the coordinates when there are no names', () => {
    expect(placeLine({ ...at, ...nowhere }, 'ru')).toBe('55.7500, -37.6200');
  });
});
