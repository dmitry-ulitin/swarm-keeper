import { OverlayContainer } from '@angular/cdk/overlay';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlaceSuggestion, PlacesApi, type Town } from '../data-access';
import { PlaceDialog, type PlaceDialogData } from './place.dialog';
import { FEATURE, FakeMap, fileLoader, literalText } from './testing';

const name = (en: string, ru = en) => ({ en, ru });
const ITALY = name('Italy', 'Италия');
const NAPLES: Town = {
  ...{ id: 1, latitude: 40.85, longitude: 14.27 },
  ...{ town: name('Naples', 'Неаполь'), region: name('Campania', 'Кампания'), country: ITALY },
};
const FLORIDA: Town = {
  ...{ id: 2, latitude: 26.14, longitude: -81.79 },
  ...{ town: name('Naples', 'Неаполь'), region: name('Florida'), country: name('United States') },
};
const KOHILA: PlaceSuggestion = {
  ...{ latitude: 59.17, longitude: 24.75, minutes: 290 },
  ...{ town: name('Kohila', 'Кохила'), region: name('Rapla'), country: name('Estonia') },
};
const NEAR: PlaceSuggestion = {
  ...{ latitude: 40.8, longitude: 14.2, minutes: 20 },
  ...{ town: NAPLES.town, region: NAPLES.region, country: ITALY },
};
const COMO = {
  ...{ latitude: 45.81, longitude: 9.08 },
  ...{ town: name('Como', 'Комо'), region: name('Lombardy'), country: ITALY },
};
const NOWHERE = { town: null, region: null, country: null };

function later<T>() {
  let give!: (value: T) => void;
  let refuse!: (why: unknown) => void;
  const answer = new Promise<T>((resolve, reject) => ([give, refuse] = [resolve, reject]));
  return { answer, give, refuse };
}

async function render(
  data: Partial<PlaceDialogData> = {},
  lang: 'en' | 'ru' = 'en',
  loading?: Promise<void>,
) {
  const close = vi.fn();
  const map = new FakeMap();
  if (loading) map.loading = loading;
  const api = {
    towns: vi.fn<(q: string) => Promise<Town[]>>(async () => [NAPLES, FLORIDA]),
    name: vi.fn<(at: unknown) => Promise<typeof NOWHERE | typeof COMO>>(async () => NOWHERE),
  };
  const all = { count: 1, now: null, placed: 0, byHand: 0, suggestions: [], ...data };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      map.provider,
      { provide: PlacesApi, useValue: api },
      { provide: MAT_DIALOG_DATA, useValue: all },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(PlaceDialog);
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  };
  await settle();
  const q = <T extends HTMLElement>(test: string) => el.querySelector<T>(`[data-test="${test}"]`);
  const text = (e: Element | null) => e?.textContent.replace(/\s+/g, ' ').trim() ?? null;
  const click = async (test: string, at = 0) => {
    el.querySelectorAll<HTMLElement>(`[data-test="${test}"]`)[at]!.click();
    await settle();
  };
  const field = () => q<HTMLInputElement>('place-town')!;
  const type = async (value: string, ms = 200) => {
    field().focus();
    field().value = value;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await settle(ms);
  };
  const options = () => [
    ...TestBed.inject(OverlayContainer)
      .getContainerElement()
      .querySelectorAll<HTMLElement>('mat-option'),
  ];
  const pick = async (at: number) => {
    options()[at]!.click();
    await settle();
  };
  const press = async (latitude: number, longitude: number) => {
    map.events.pressed({ latitude, longitude });
    await settle();
  };
  const save = () => q<HTMLButtonElement>('place-save')!;
  const saved = async () => {
    save().click();
    await settle();
    return close.mock.lastCall?.[0];
  };
  const called = () => text(q('place-name'));
  const point = () => [...map.pins.values()][0] ?? null;
  return {
    ...{ api, map, el, q, text, click, field, type, options, pick, press, save, saved, called },
    ...{ point, close, settle },
  };
}

describe('PlaceDialog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('Save is off until there is a point; a suggestion, a town and a press set it, the last wins', async () => {
    const d = await render({ suggestions: [NEAR, KOHILA] });
    expect(d.save().disabled).toBe(true);
    expect(d.point()).toBeNull();
    expect(d.called()).toBe('Choose a town or press the map');
    await d.click('place-suggestion', 1);
    expect(d.save().disabled).toBe(false);
    expect(d.point()).toEqual([59.17, 24.75]);
    await d.type('Неап');
    await d.pick(0);
    expect(d.point()).toEqual([40.85, 14.27]);
    expect(d.field().value).toBe('Naples');
    await d.press(1, 2);
    expect(d.point()).toEqual([1, 2]);
    // It is not in Naples any more.
    expect(d.field().value).toBe('');
    expect(await d.saved()).toEqual({ place: { latitude: 1, longitude: 2 }, onlyMissing: false });
  });

  it('says how near in time the suggestions were taken, and which one is chosen', async () => {
    const d = await render({ suggestions: [NEAR, KOHILA, { ...KOHILA, ...NOWHERE, minutes: 0 }] });
    const all = [...d.el.querySelectorAll('[data-test="place-suggestion"]')];
    expect(all.map(d.text)).toEqual([
      'Naples, Italy · 20 min',
      'Kohila, Estonia · 5 hr',
      '59.1700, 24.7500 · 1 min',
    ]);
    await d.click('place-suggestion', 0);
    expect(all.map((one) => one.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(await d.saved()).toEqual({
      place: { latitude: 40.8, longitude: 14.2 },
      onlyMissing: false,
    });
  });

  it('without suggestions there is no such line', async () => {
    const d = await render();
    expect(d.q('place-near')).toBeNull();
  });

  it('a town is asked for 200 ms after typing; an answer to older words is dropped', async () => {
    const d = await render();
    await d.type('Н', 100);
    await d.type(' Неа ', 199);
    expect(d.api.towns).not.toHaveBeenCalled();
    const older = later<Town[]>();
    d.api.towns.mockReturnValueOnce(older.answer);
    await d.settle(1);
    expect(d.api.towns.mock.calls).toEqual([['Неа']]);
    await d.type('Неаполь');
    expect(d.api.towns).toHaveBeenLastCalledWith('Неаполь');
    const shown = d.options().map(d.text);
    expect(shown).toEqual(['Naples Campania, Italy', 'Naples Florida, United States']);
    older.give([]);
    await d.settle();
    expect(d.options().map(d.text)).toEqual(shown);
    await d.type('');
    expect(d.api.towns).toHaveBeenCalledTimes(2);
    expect(d.options()).toEqual([]);
  });

  it('one letter is not a town yet: nobody is asked and nothing is said', async () => {
    const d = await render();
    d.api.towns.mockResolvedValue([]);
    for (const text of ['Н', ' н. ', 'L-']) {
      await d.type(text);
      expect(d.q('place-town-note')).toBeNull();
    }
    expect(d.api.towns).not.toHaveBeenCalled();
    await d.type('Нн');
    expect(d.api.towns).toHaveBeenCalledExactlyOnceWith('Нн');
    expect(d.q('place-town-note')).not.toBeNull();
  });

  it('typed words without a chosen town save nothing, not even what was chosen before', async () => {
    const d = await render({ suggestions: [NEAR] });
    await d.click('place-suggestion');
    const answer = later<Town[]>();
    d.api.towns.mockReturnValueOnce(answer.answer);
    await d.type('Kohi');
    expect(d.save().disabled).toBe(true);
    expect(d.point()).toBeNull();
    d.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await d.saved();
    expect(d.close).not.toHaveBeenCalled();
    answer.give([NAPLES]);
    await d.settle();
    expect(d.save().disabled).toBe(true);
  });

  it('a press on the map while towns are looked for: their answer changes nothing', async () => {
    const d = await render();
    const answer = later<Town[]>();
    d.api.towns.mockReturnValueOnce(answer.answer);
    await d.type('Неа');
    await d.press(1, 2);
    answer.give([NAPLES]);
    await d.settle();
    expect(d.options()).toEqual([]);
    expect(d.point()).toEqual([1, 2]);
  });

  it('says that there is no such town, or that it could not look', async () => {
    const d = await render();
    d.api.towns.mockResolvedValueOnce([]);
    await d.type('Ннн');
    expect(d.text(d.q('place-town-note'))).toBe('No such town');
    d.api.towns.mockRejectedValueOnce({ status: 0 });
    await d.type('Неа');
    expect(d.text(d.q('place-town-note'))).toBe("Couldn't look for the town. Try again");
    await d.type('Неап');
    expect(d.q('place-town-note')).toBeNull();
  });

  it('the name: a town’s at once, a point’s from the server, coordinates when it has none', async () => {
    const d = await render();
    await d.type('Неа');
    await d.pick(1);
    expect(d.called()).toBe('Naples, Florida, United States');
    expect(d.api.name).not.toHaveBeenCalled();
    d.api.name.mockResolvedValueOnce(COMO);
    await d.press(45.8, 9.1);
    expect(d.api.name).toHaveBeenLastCalledWith({ latitude: 45.8, longitude: 9.1 });
    expect(d.called()).toBe('Como, Lombardy, Italy');
    await d.press(1, 2);
    expect(d.called()).toBe('1.0000, 2.0000');
    d.api.name.mockRejectedValueOnce({ status: 0 });
    await d.press(3, 4);
    expect(d.called()).toBe('3.0000, 4.0000');
  });

  it('a late name of an earlier point is dropped', async () => {
    const d = await render();
    const first = later<typeof COMO>();
    d.api.name.mockReturnValueOnce(first.answer);
    await d.press(45.8, 9.1);
    await d.press(1, 2);
    first.give(COMO);
    await d.settle();
    expect(d.called()).toBe('1.0000, 2.0000');
  });

  it('opens at the photo’s place, else at the first suggestion, else at the world', async () => {
    const own = await render({ now: COMO, placed: 1, suggestions: [NEAR] });
    expect(own.map.at).toMatchObject({ latitude: 45.81, longitude: 9.08 });
    expect(own.point()).toEqual([45.81, 9.08]);
    expect(own.called()).toBe('Como, Lombardy, Italy');
    // Nothing is chosen yet.
    expect(own.save().disabled).toBe(true);
    TestBed.resetTestingModule();
    const near = await render({ suggestions: [NEAR] });
    expect(near.map.at).toMatchObject({ latitude: 40.8, longitude: 14.2 });
    expect(near.point()).toBeNull();
    TestBed.resetTestingModule();
    const world = await render();
    expect((world.map.at as { zoom: number }).zoom).toBeLessThan(2);
  });

  it('the map goes to a chosen town or suggestion, not to a press', async () => {
    const d = await render({ suggestions: [KOHILA] });
    await d.press(1, 2);
    expect(d.map.went).toEqual([]);
    await d.click('place-suggestion');
    expect(d.map.went).toMatchObject([{ latitude: 59.17, longitude: 24.75 }]);
  });

  it('a town chosen while the map is loading: the map goes there once it is there', async () => {
    const loading = later<void>();
    const d = await render({ suggestions: [NEAR, KOHILA] }, 'en', loading.answer);
    await d.click('place-suggestion', 1);
    expect(d.map.went).toEqual([]);
    loading.give();
    await d.settle();
    expect(d.map.went).toMatchObject([{ latitude: 59.17, longitude: 24.75 }]);
    d.map.move(d.map.now);
    expect(d.map.went).toHaveLength(1);
  });

  describe('photos that have a place', () => {
    const radios = (d: Awaited<ReturnType<typeof render>>) => [
      ...d.el.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];

    it('some: they are left as they are, unless told to replace', async () => {
      const d = await render({ count: 52, placed: 12 });
      expect(d.text(d.el.querySelector('h2'))).toBe('Place, 52 photos');
      expect(d.text(d.q('place-have'))).toBe('12 photos already have a place:');
      await d.press(1, 2);
      expect(await d.saved()).toMatchObject({ onlyMissing: true });
      radios(d)[1]!.click();
      expect(await d.saved()).toMatchObject({ onlyMissing: false });
    });

    it('all: says so, and there is no choice', async () => {
      const d = await render({ count: 3, placed: 3 });
      expect(radios(d)).toEqual([]);
      expect(d.text(d.q('place-all'))).toContain('It will be replaced');
      await d.press(1, 2);
      expect(await d.saved()).toMatchObject({ onlyMissing: false });
    });

    it('none, or one photo: nothing is said', async () => {
      const none = await render({ count: 3 });
      expect([none.q('place-have'), none.q('place-all')]).toEqual([null, null]);
      TestBed.resetTestingModule();
      const one = await render({ count: 1, placed: 1, now: COMO });
      expect(one.text(one.el.querySelector('h2'))).toBe('Place');
      expect([one.q('place-have'), one.q('place-all')]).toEqual([null, null]);
      await one.press(1, 2);
      expect(await one.saved()).toMatchObject({ onlyMissing: false });
    });

    it('nobody knows how many: they are left all the same', async () => {
      const d = await render({ count: 3, placed: null });
      expect(d.text(d.q('place-have'))).toBe('If a photo already has a place:');
      await d.press(1, 2);
      expect(await d.saved()).toMatchObject({ onlyMissing: true });
    });

    it('the given place can be taken back when there is one', async () => {
      const none = await render({ placed: 1, now: COMO });
      expect(none.q('place-remove')).toBeNull();
      TestBed.resetTestingModule();
      const d = await render({ count: 3, placed: 2, byHand: 1 });
      await d.click('place-remove');
      expect(d.close).toHaveBeenCalledExactlyOnceWith({ place: null, onlyMissing: false });
    });
  });

  it('no map file: its box says so, and a town can be saved', async () => {
    const d = await render();
    d.map.events.failed('file');
    await d.settle();
    expect(d.text(d.q('place-no-map'))).toContain('The map is not installed on the server.');
    expect(d.called()).toBe('');
    await d.type('Неа');
    await d.pick(0);
    expect(d.called()).toBe('Naples, Campania, Italy');
    expect(await d.saved()).toEqual({
      place: { latitude: 40.85, longitude: 14.27 },
      onlyMissing: false,
    });
  });

  it('a map that did not come this time is asked for again', async () => {
    const d = await render();
    d.map.events.failed('read');
    await d.settle();
    expect(d.q('map')).toBeNull();
    await d.click('place-map-retry');
    expect(d.q('map')).not.toBeNull();
  });

  it('Cancel changes nothing', async () => {
    const d = await render({ suggestions: [NEAR] });
    await d.click('place-suggestion');
    await d.click('place-cancel');
    expect(d.close).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('speaks Russian', async () => {
    const d = await render({ count: 52, placed: 12, suggestions: [NEAR] }, 'ru');
    expect(d.text(d.el.querySelector('h2'))).toBe('Место, 52 фото');
    expect(d.text(d.q('place-suggestion'))).toBe('Неаполь, Италия · 20 мин');
  });

  it('has no text of its own in the template', () =>
    expect(literalText(`${FEATURE}/place.dialog.html`)).toBe(''));
});
