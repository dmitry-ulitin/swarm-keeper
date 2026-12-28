import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TagsApi } from '@swarm-keeper/web-core';
import { beforeEach, describe, expect, it } from 'vitest';
import { TagEdits, type TagsChanged } from './tag-edits';
import { FakeTagsApi } from './testing';

const settle = () => new Promise((resolve) => setTimeout(resolve));
const refusal = (code: string) => ({ status: 409, error: { code, params: {} } });
const none = { add: [], remove: [] };

describe('TagEdits', () => {
  let api: FakeTagsApi;
  let edits: TagEdits;
  let told: TagsChanged[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeTagsApi();
    TestBed.configureTestingModule({ providers: [{ provide: TagsApi, useValue: api }] });
    edits = TestBed.inject(TagEdits);
    told = [];
    TestBed.runInInjectionContext(() => edits.listen((change) => told.push(change)));
  });

  /** The requests wait until they are released, one by one. */
  function hold(): () => Promise<void> {
    const waiting: (() => void)[] = [];
    api.before = () => new Promise((resolve) => waiting.push(resolve));
    return async () => {
      waiting.shift()!();
      await settle();
    };
  }

  it('add then remove on one photo: two requests in order, the second after the first answered', async () => {
    const release = hold();
    const first = edits.change(['a'], { ...none, add: ['Дача'] });
    const second = edits.change(['a'], { ...none, remove: ['дача'] });
    await settle();
    expect(api.sent).toEqual([{ ids: ['a'], add: ['Дача'], remove: [] }]);
    expect(told).toEqual([]);
    await release();
    expect(told).toEqual([{ added: [{ name: 'Дача', ids: ['a'] }], removed: [], gone: [] }]);
    expect(api.sent).toHaveLength(2);
    await release();
    expect(await first).toEqual({ changes: [told[0]], left: [], failure: null });
    expect((await second).changes).toEqual([
      { added: [], removed: [{ name: 'Дача', ids: ['a'] }], gone: [] },
    ]);
    expect(api.tags['a']).toEqual([]);
  });

  it('501 ids: two requests; the second fails: the first is told, left has one id, failure FAILED', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);
    api.before = (nth) => {
      if (nth === 2) throw { status: 0 };
    };
    const outcome = await edits.change(ids, { ...none, add: ['Дача'] });
    expect(api.sent.map((request) => request.ids.length)).toEqual([500, 1]);
    expect(told).toEqual([
      { added: [{ name: 'Дача', ids: ids.slice(0, 500) }], removed: [], gone: [] },
    ]);
    expect(outcome).toEqual({ changes: told, left: ['m500'], failure: 'FAILED' });
  });

  it('409 TOO_MANY_TAGS stops there with that failure, and the next change is sent all the same', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);
    api.before = (nth) => {
      if (nth === 1) throw refusal('TOO_MANY_TAGS');
    };
    const outcome = await edits.change(ids, { ...none, add: ['Дача'] });
    expect(outcome).toEqual({ changes: [], left: ids, failure: 'TOO_MANY_TAGS' });
    expect(api.sent).toHaveLength(1);
    expect(told).toEqual([]);
    expect((await edits.change(['a'], { ...none, add: ['Дача'] })).failure).toBeNull();
  });

  it('a photo gone meanwhile is told as gone and the others are sent again', async () => {
    api.gone.add('b');
    const outcome = await edits.change(['a', 'b', 'c'], { ...none, add: ['Дача'] });
    expect(api.sent.map(({ ids }) => ids)).toEqual([
      ['a', 'b', 'c'],
      ['a', 'c'],
    ]);
    expect(told).toEqual([
      { added: [], removed: [], gone: ['b'] },
      { added: [{ name: 'Дача', ids: ['a', 'c'] }], removed: [], gone: [] },
    ]);
    expect(outcome).toEqual({ changes: told, left: [], failure: null });
  });

  it('undo gives back each photo its own tags and spellings, over 501 photos', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);
    const full = Array.from({ length: 18 }, (_, i) => `t${i}`);
    for (const [i, id] of ids.entries()) {
      api.tags[id] = [[...full, 'Дача'], ['дача', 'Лето'], ['Лето'], []][i % 4]!;
    }
    const before = structuredClone(api.tags);
    const { changes } = await edits.change(ids, { add: ['Лето', 'Море'], remove: ['ДАЧА'] });
    const most = () => Math.max(...Object.values(api.tags).map((tags) => tags.length));
    api.before = () => expect(most()).toBeLessThanOrEqual(20);
    api.sent.length = 0;
    expect(await edits.undo(changes)).toBe(true);
    for (const id of ids) expect(api.tags[id]!.toSorted()).toEqual(before[id]!.toSorted());
    // Removals first: no photo passes the limit on the way.
    const kinds = api.sent.map(({ add }) => (add.length > 0 ? 'add' : 'remove'));
    expect(kinds).toEqual(kinds.toSorted().toReversed());
    expect(api.sent.every((request) => request.ids.length <= 500)).toBe(true);
  });

  it('undo says when some could not be put back', async () => {
    const { changes } = await edits.change(['a'], { ...none, add: ['Дача'] });
    api.before = () => {
      throw { status: 0 };
    };
    expect(await edits.undo(changes)).toBe(false);
  });

  it('sends nothing for nothing, and tells nobody that nothing changed', async () => {
    expect(await edits.change([], { ...none, add: ['Дача'] })).toEqual({
      changes: [],
      left: [],
      failure: null,
    });
    await edits.change(['a'], none);
    expect(api.sent).toEqual([]);
    await edits.change(['a'], { ...none, remove: ['Дача'] });
    expect(told).toEqual([]);
  });

  it('a listener is told nothing once its place is gone', async () => {
    const place = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    let heard = 0;
    runInInjectionContext(place, () => edits.listen(() => heard++));
    await edits.change(['a'], { ...none, add: ['Дача'] });
    place.destroy();
    await edits.change(['a'], { ...none, add: ['Лето'] });
    expect(heard).toBe(1);
  });
});
