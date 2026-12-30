import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlacesApi } from '../data-access';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { FakePlacesApi } from '../data-access/testing';
import { PhotoPlacing } from './photo-placing';
import { PlaceDialog, type PlaceDialogData, type PlaceDialogResult } from './place.dialog';
import { fileLoader } from './testing';

const COMO = { latitude: 45.81, longitude: 9.08 };
const GIVE: PlaceDialogResult = { place: COMO, onlyMissing: false };
const name = (en: string) => ({ en, ru: en });
const near = (town: string | null, minutes: number, longitude = 9) => ({
  ...{ latitude: 45, longitude, minutes },
  ...{ town: town ? name(town) : null, region: null, country: null },
});

async function setup(answer?: PlaceDialogResult) {
  const api = new FakePlacesApi();
  const undo = new Subject<void>();
  const snack = vi.fn((message: string, action?: string) => {
    void [message, action];
    return { onAction: () => undo, dismiss: vi.fn() };
  });
  const asked = vi.fn((component: unknown, config: { data: PlaceDialogData }) => {
    void [component, config];
    return { afterClosed: () => of(answer) };
  });
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: PlacesApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: MatDialog, useValue: { open: asked } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  await firstValueFrom(TestBed.inject(TranslocoService).load('gallery/en'));
  const placing = TestBed.inject(PhotoPlacing);
  const said = () => snack.mock.calls.map(([message, action]) => [message, action]);
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const data = () => asked.mock.lastCall![1].data;
  return { api, placing, undo, said, settle, asked, data };
}
const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);

describe('PhotoPlacing', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('tells the dialog what the photos have, over two requests', async () => {
    const { api, placing, asked, data } = await setup();
    api.places = { m0: COMO, m500: COMO };
    api.byFile.add('m1');
    expect(await placing.open(ids)).toEqual([]);
    expect(api.summed.map((part) => part.length)).toEqual([500, 1]);
    expect(asked.mock.lastCall![0]).toBe(PlaceDialog);
    expect(data()).toEqual({ count: 501, now: null, placed: 3, byHand: 2, suggestions: [] });
    expect(api.sent).toEqual([]);
  });

  it('of the suggestions, three different ones, the nearest in time first', async () => {
    const { api, placing, data } = await setup();
    const parts = [
      [near('Como', 30), near('Lecco', 50), near(null, 60)],
      [near('Lecco', 5), near('Como', 40), near(null, 90, 20)],
    ];
    vi.spyOn(api, 'summary').mockImplementation(async () => ({
      ...{ placed: 0, byHand: 0, suggestions: parts.shift()! },
    }));
    await placing.open(ids);
    expect(data().suggestions).toEqual([near('Lecco', 5), near('Como', 30), near(null, 60)]);
  });

  it('what the photos have cannot be read: the dialog opens without it', async () => {
    const { api, placing, data } = await setup();
    vi.spyOn(api, 'summary').mockRejectedValue({ status: 0 });
    const now = { ...COMO, town: name('Como'), region: null, country: null };
    await placing.open(['a', 'b']);
    expect(data()).toEqual({ count: 2, now: null, placed: null, byHand: 0, suggestions: [] });
    await placing.open(['a'], now);
    expect(data()).toMatchObject({ count: 1, now, placed: 1 });
  });

  it('says how many changed and offers Undo; Undo puts everything back', async () => {
    const { api, placing, undo, said, settle } = await setup(GIVE);
    api.places = { a: { latitude: 1, longitude: 2 }, c: COMO };
    const before = structuredClone(api.places);
    expect(await placing.open(['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    // The third had nothing to change.
    expect(said()).toEqual([['Place changed on 2 photos', 'Undo']]);
    undo.next();
    await settle();
    expect(api.places).toEqual(before);
    expect(said()).toHaveLength(1);
  });

  it('nothing changed: nothing to undo', async () => {
    const { api, placing, said } = await setup({ place: null, onlyMissing: false });
    expect(await placing.open(['a'])).toEqual(['a']);
    expect(api.sent).toHaveLength(1);
    expect(said()).toEqual([]);
  });

  it('partly failed: says what changed and what did not, Undo is for what changed, and only the done ids are returned', async () => {
    const { api, placing, undo, said, settle } = await setup(GIVE);
    api.before = (nth) => {
      if (nth === 2) throw { status: 0 };
    };
    expect(await placing.open(ids)).toEqual(ids.slice(0, 500));
    expect(said()).toEqual([['Place changed on 500 photos, but not on 1 more. Try again', 'Undo']]);
    undo.next();
    await settle();
    expect(api.places).toEqual({});
  });

  it('all failed: says so, with nothing to undo; an Undo that fails says so too', async () => {
    const { api, placing, undo, said, settle } = await setup(GIVE);
    const refuse = () => {
      throw { status: 0 };
    };
    api.before = refuse;
    expect(await placing.open(['a'])).toEqual([]);
    api.before = () => undefined;
    await placing.open(['a']);
    api.before = refuse;
    undo.next();
    await settle();
    expect(said()).toEqual([
      ["Couldn't change the place. Try again", undefined],
      ['Place changed on 1 photo', 'Undo'],
      ["Couldn't bring the places back", undefined],
    ]);
  });

  it('the photo is not on the screen any more when the dialog could open: it does not', async () => {
    const { api, placing, asked } = await setup(GIVE);
    let shown = true;
    const read = api.summary.bind(api);
    vi.spyOn(api, 'summary').mockImplementation(async (ids) => {
      shown = false;
      return read(ids);
    });
    expect(await placing.open(['a'], null, () => shown)).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(api.sent).toEqual([]);
    // The next one is asked about as ever.
    expect(await placing.open(['b'], null, () => true)).toEqual(['b']);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('pressed again while it asks, opens one dialog', async () => {
    const { placing, asked } = await setup();
    await Promise.all([placing.open(['a']), placing.open(['a'])]);
    expect(asked).toHaveBeenCalledOnce();
    await placing.open(['a']);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(await placing.open([])).toEqual([]);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
