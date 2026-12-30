import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlaceEdits, type PlacesChanged } from './place-edits';
import { PlacesApi } from './places-api';
import { FakePlacesApi } from './testing';

const COMO = { latitude: 45.8, longitude: 9.1 };
const MOSCOW = { latitude: 55.75, longitude: 37.62 };
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('PlaceEdits', () => {
  let api: FakePlacesApi;
  let edits: PlaceEdits;
  let told: PlacesChanged[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakePlacesApi();
    TestBed.configureTestingModule({ providers: [{ provide: PlacesApi, useValue: api }] });
    edits = TestBed.inject(PlaceEdits);
    told = [];
    TestBed.runInInjectionContext(() => edits.listen((change) => told.push(change)));
  });
  const many = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);

  it('sends 500 photos at a time, one request after another', async () => {
    const waiting: (() => void)[] = [];
    api.before = () => new Promise((resolve) => waiting.push(resolve));
    const done = edits.change(many(1200), COMO, true);
    const next = edits.change(['m0'], MOSCOW, false);
    for (const sent of [1, 2, 3, 4]) {
      await settle();
      expect(api.sent).toHaveLength(sent);
      waiting.shift()!();
    }
    expect(api.sent.map(({ changes }) => changes[0]!.ids.length)).toEqual([500, 500, 200, 1]);
    expect(api.sent.map(({ onlyMissing }) => onlyMissing)).toEqual([true, true, true, false]);
    expect((await done).changes).toHaveLength(3);
    await next;
    expect(api.places['m0']).toEqual(MOSCOW);
    expect(told).toHaveLength(4);
  });

  it('a request that fails stops there: what was changed is told, the rest is left', async () => {
    const ids = many(1200);
    api.before = (nth) => {
      if (nth === 2) throw { status: 0 };
    };
    const outcome = await edits.change(ids, COMO, false);
    expect(outcome).toEqual({
      changes: [{ changed: [{ ids: ids.slice(0, 500), place: null }], gone: [] }],
      ...{ left: ids.slice(500), failed: true },
    });
    expect(told).toEqual(outcome.changes);
    expect(await edits.undo(outcome.changes)).toBe(true);
    expect(api.places).toEqual({});
  });

  it('a photo gone meanwhile is told as gone and the others are sent again', async () => {
    api.gone.add('b');
    const outcome = await edits.change(['a', 'b', 'c'], COMO, false);
    expect(outcome).toEqual({
      changes: [
        { changed: [], gone: ['b'] },
        { changed: [{ ids: ['a', 'c'], place: null }], gone: [] },
      ],
      ...{ left: [], failed: false },
    });
    expect(told).toEqual(outcome.changes);
  });

  it('undo gives every photo what it had, though others have places', async () => {
    api.places = { a: COMO, b: MOSCOW, d: COMO };
    api.byFile.add('c');
    const { changes } = await edits.change(
      ['a', 'b', 'c', 'd'],
      { latitude: 1, longitude: 2 },
      false,
    );
    api.gone.add('d');
    api.sent.length = 0;
    expect(await edits.undo(changes)).toBe(true);
    expect(api.places).toMatchObject({ a: COMO, b: MOSCOW });
    expect(api.places['c']).toBeUndefined();
    expect(api.sent.every(({ onlyMissing }) => !onlyMissing)).toBe(true);
  });

  it('undo says when some could not be put back', async () => {
    const { changes } = await edits.change(['a'], COMO, false);
    api.before = () => {
      throw { status: 0 };
    };
    expect(await edits.undo(changes)).toBe(false);
  });

  it('sends nothing for nothing, and tells nobody that nothing changed', async () => {
    expect(await edits.change([], COMO, false)).toEqual({ changes: [], left: [], failed: false });
    expect(api.sent).toEqual([]);
    api.places = { a: COMO };
    expect((await edits.change(['a'], COMO, false)).changes).toEqual([]);
    expect(told).toEqual([]);
  });
});
