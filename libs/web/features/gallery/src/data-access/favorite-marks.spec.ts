import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { FavoriteMarks } from './favorite-marks';
import { TimelineApi } from './timeline-api';

/** Answers when the test says so: `true`, or the failure to give. */
class FakeApi {
  sent: { ids: string[]; favorite: boolean; answer: (how: true | object) => void }[] = [];
  setFavorite(ids: string[], favorite: boolean): Promise<{ changed: string[] }> {
    return new Promise((resolve, reject) => {
      const answer = (how: true | object) =>
        how === true ? resolve({ changed: ids }) : reject(how);
      this.sent.push({ ids, favorite, answer });
    });
  }
}

const OFFLINE = { status: 0 };
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('FavoriteMarks', () => {
  let api: FakeApi;
  let marks: FavoriteMarks;
  /** What the listener was told: `step ids=favorite`. */
  let told: string[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeApi();
    TestBed.configureTestingModule({ providers: [{ provide: TimelineApi, useValue: api }] });
    marks = TestBed.inject(FavoriteMarks);
    told = [];
    TestBed.runInInjectionContext(() =>
      marks.listen((ids, favorite, step) => told.push(`${step} ${ids.join()}=${favorite}`)),
    );
  });

  /** Answers the request sent last. */
  async function answer(how: true | object): Promise<void> {
    await settle();
    api.sent.at(-1)!.answer(how);
    await settle();
  }

  it('shows at once, sends one request at a time and in order', async () => {
    const first = marks.set(['a'], true);
    const second = marks.set(['b'], true);
    expect(told).toEqual(['shown a=true', 'shown b=true']);
    await settle();
    expect(api.sent.map(({ ids }) => ids)).toEqual([['a']]);
    await answer(true);
    expect(await first).toEqual(['a']);
    expect(api.sent.map(({ ids }) => ids)).toEqual([['a'], ['b']]);
    await answer(true);
    expect(await second).toEqual(['b']);
    expect(told.slice(2)).toEqual(['saved a=true', 'saved b=true']);
  });

  it('on, off, on while the first is on its way: the last press stands', async () => {
    void marks.set(['a'], true);
    void marks.set(['a'], false);
    void marks.set(['a'], true);
    for (let i = 0; i < 3; i++) await answer(true);
    expect(api.sent.map(({ favorite }) => favorite)).toEqual([true, false, true]);
    expect(told).toEqual(['shown a=true', 'shown a=false', 'shown a=true', 'saved a=true']);
  });

  it('a press that fails after a later one is not taken back: the later one decides', async () => {
    const first = marks.set(['a'], true);
    void marks.set(['a'], false);
    void first.catch(() => undefined);
    await answer(OFFLINE);
    await answer(true);
    await expect(first).rejects.toBe(OFFLINE);
    expect(told).toEqual(['shown a=true', 'shown a=false', 'saved a=false']);
  });

  it.each([
    ['saved', true as const, true],
    ['refused', OFFLINE, false],
  ])(
    'the last press fails: back to what the server has, the first being %s',
    async (_, how, has) => {
      marks.set(['a'], true).catch(() => undefined);
      const last = marks.set(['a'], false);
      last.catch(() => undefined);
      await answer(how);
      await answer(OFFLINE);
      await expect(last).rejects.toBe(OFFLINE);
      expect(told.slice(2)).toEqual([`undone a=${has}`]);
    },
  );

  it('a later mark is sent after a failed one', async () => {
    marks.set(['a'], true).catch(() => undefined);
    const next = marks.set(['b'], true);
    await answer(OFFLINE);
    await answer(true);
    expect(await next).toEqual(['b']);
  });

  it('501 go in two requests: the second fails, 500 are saved and one is undone', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);
    const all = marks.set(ids, true);
    all.catch(() => undefined);
    await answer(true);
    await answer(OFFLINE);
    await expect(all).rejects.toBe(OFFLINE);
    expect(api.sent.map((request) => request.ids.length)).toEqual([500, 1]);
    expect(told.slice(1)).toEqual([`saved ${ids.slice(0, 500).join()}=true`, 'undone m500=false']);
  });

  it('a photo gone meanwhile is told so, and the others are saved', async () => {
    const all = marks.set(['a', 'b', 'c'], true);
    await answer({ status: 404, error: { code: 'NOT_FOUND', params: { id: 'b' } } });
    await answer(true);
    expect(await all).toEqual(['a', 'c']);
    expect(told.slice(1)).toEqual(['gone b=true', 'saved a,c=true']);
  });

  it('until a press is answered, what is read shows the star as it was pressed last', async () => {
    const read = { id: 'a', favorite: false };
    void marks.set(['a'], true);
    expect(marks.current(read)).toEqual({ id: 'a', favorite: true });
    const last = marks.set(['a'], false);
    last.catch(() => undefined);
    await answer(true);
    expect(marks.current({ id: 'a', favorite: true }).favorite).toBe(false);
    await answer(OFFLINE);
    expect(marks.current(read)).toBe(read);
  });

  it('sends nothing for nothing', async () => {
    expect(await marks.set([], true)).toEqual([]);
    expect([api.sent, told]).toEqual([[], []]);
  });

  it('a listener is told nothing once its place is gone', async () => {
    const place = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    let heard = 0;
    runInInjectionContext(place, () => marks.listen(() => heard++));
    void marks.set(['a'], true);
    place.destroy();
    await answer(true);
    expect(heard).toBe(1);
  });
});
