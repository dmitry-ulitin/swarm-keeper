import { describe, expect, it } from 'vitest';
import {
  NO_PICKS,
  type Picks,
  between,
  dropPicks,
  pickRange,
  pickStretch,
  toggleGroup,
  togglePick,
} from './picks';

const order = ['a', 'b', 'c', 'd', 'e'];
const ids = (picks: Picks) => [...picks.ids];

describe('picks', () => {
  it('between takes both ends in either direction, and nothing when one is missing', () => {
    expect(between(order, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(between(order, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(between(order, 'c', 'c')).toEqual(['c']);
    expect(between(order, 'b', 'x')).toEqual([]);
    expect(between(order, 'x', 'b')).toEqual([]);
  });

  it('a range takes both ends in either direction and never takes photos out', () => {
    expect(ids(pickRange(togglePick(NO_PICKS, 'b'), order, 'd'))).toEqual(['b', 'c', 'd']);
    const back = pickRange(togglePick(NO_PICKS, 'd'), order, 'b');
    expect(new Set(back.ids)).toEqual(new Set(['b', 'c', 'd']));
    expect(new Set(pickRange(back, order, 'c').ids)).toEqual(new Set(['b', 'c', 'd']));
  });

  it('the end of a range starts the next one', () => {
    const p = pickRange(pickRange(togglePick(NO_PICKS, 'a'), order, 'b'), order, 'd');
    expect(p.anchor).toBe('d');
    expect(p.ids.size).toBe(4);
  });

  it('without a photo to start from, only the clicked one is selected', () => {
    expect(ids(pickRange(NO_PICKS, order, 'c'))).toEqual(['c']);
    const takenOut = togglePick(togglePick(NO_PICKS, 'a'), 'a');
    expect(ids(pickRange(takenOut, order, 'c'))).toEqual(['c']);
    const deleted = dropPicks(togglePick(NO_PICKS, 'a'), new Set(['a']));
    expect(ids(pickRange(deleted, order, 'c'))).toEqual(['c']);
  });

  it('a stretch gives back what it added, and leaves what was selected before', () => {
    let p = togglePick(NO_PICKS, 'd');
    p = pickStretch(p, order, 'b', 'c', true);
    p = pickStretch(p, order, 'b', 'd', false);
    p = pickStretch(p, order, 'b', 'e', false);
    expect(new Set(p.ids)).toEqual(new Set(['b', 'c', 'd', 'e']));
    p = pickStretch(p, order, 'b', 'b', false);
    expect(new Set(p.ids)).toEqual(new Set(['b', 'd']));
    expect(p.anchor).toBe('b');
    // Shift pressed anew: what is selected by now stays.
    p = pickStretch(p, order, 'b', 'a', true);
    p = pickStretch(p, order, 'b', 'b', false);
    expect(new Set(p.ids)).toEqual(new Set(['b', 'd']));
  });

  it('a group: the rest comes, then all of it goes', () => {
    const some = togglePick(NO_PICKS, 'b');
    const all = toggleGroup(some, ['a', 'b', 'c']);
    expect(new Set(all.ids)).toEqual(new Set(['a', 'b', 'c']));
    expect(all.anchor).toBe('a');
    expect(toggleGroup(all, ['a', 'b', 'c'])).toEqual(NO_PICKS);
    expect(toggleGroup(some, [])).toEqual(some);
  });

  it('dropping other photos leaves the selection as it is', () => {
    const p = togglePick(NO_PICKS, 'a');
    expect(dropPicks(p, new Set(['z']))).toBe(p);
    expect(dropPicks(pickRange(p, order, 'c'), new Set(['b'])).anchor).toBe('c');
  });
});
