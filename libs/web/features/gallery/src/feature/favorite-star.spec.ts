import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { provideWebCore } from '@swarm-keeper/web-core';
import { Subject, firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FavoriteMarks } from '../data-access';
import { FavoriteStar } from './favorite-star';
import { fileLoader } from './testing';

const REMOVED = ['Removed from favorites: 1', 'Undo', { duration: 8000 }];
const FAILED = ['Could not change favorites. Try again', undefined, { duration: 8000 }];

describe('FavoriteStar', () => {
  let star: FavoriteStar;
  let undo: Subject<void>;
  const marks = vi.fn<(ids: readonly string[], favorite: boolean) => Promise<string[]>>();
  const dismiss = vi.fn();
  const snack = vi.fn();

  beforeEach(async () => {
    TestBed.resetTestingModule();
    undo = new Subject();
    dismiss.mockReset();
    marks.mockReset().mockImplementation(async (ids) => [...ids]);
    snack.mockReset().mockImplementation(() => ({ onAction: () => undo, dismiss }));
    TestBed.configureTestingModule({
      providers: [
        provideWebCore(),
        fileLoader,
        provideTranslocoScope('gallery'),
        { provide: FavoriteMarks, useValue: { set: marks } },
        { provide: MatSnackBar, useValue: { open: snack } },
      ],
    });
    const transloco = TestBed.inject(TranslocoService);
    await firstValueFrom(transloco.load('en'));
    await firstValueFrom(transloco.load('gallery/en'));
    star = TestBed.inject(FavoriteStar);
  });

  it('says nothing when it works', async () => {
    await star.set(['a'], true, false);
    await star.set(['a'], false, false);
    expect(marks.mock.calls).toEqual([
      [['a'], true],
      [['a'], false],
    ]);
    expect(snack).not.toHaveBeenCalled();
  });

  it('says so when it fails or the photo is gone', async () => {
    marks.mockRejectedValueOnce(new Error('offline'));
    await star.set(['a'], true, false);
    expect(snack.mock.calls).toEqual([FAILED]);
    marks.mockResolvedValueOnce([]);
    await star.set(['a'], true, false);
    expect(snack.mock.calls).toEqual([FAILED, FAILED]);
  });

  it('with undo: a message at once, and Undo marks the same photo again', async () => {
    let release!: (ids: string[]) => void;
    marks.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const marking = star.set(['a'], false, true);
    expect(snack.mock.calls).toEqual([REMOVED]);
    undo.next();
    release(['a']);
    await marking;
    expect(marks.mock.calls).toEqual([
      [['a'], false],
      [['a'], true],
    ]);
    expect(snack).toHaveBeenCalledTimes(1);
  });

  it('a failure takes the place of the offer to undo', async () => {
    marks.mockRejectedValueOnce(new Error('offline'));
    await star.set(['a'], false, true);
    expect(snack.mock.calls).toEqual([REMOVED, FAILED]);
  });

  it('setting the star again takes the message away', async () => {
    await star.set(['a'], false, true);
    expect(dismiss).not.toHaveBeenCalled();
    await star.set(['a'], true, false);
    expect(dismiss).toHaveBeenCalledTimes(1);
    await star.set(['a'], true, false);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('a selection: how many left the filter, and Undo for exactly those', async () => {
    await star.forSelection(async () => ['a', 'c'], false, true);
    expect(snack.mock.calls).toEqual([['Removed from favorites: 2', 'Undo', { duration: 8000 }]]);
    undo.next();
    expect(marks.mock.calls).toEqual([[['a', 'c'], true]]);
    snack.mockClear();
    await star.forSelection(async () => ['a'], true, false);
    expect(snack).not.toHaveBeenCalled();
    await star.forSelection(() => Promise.reject(new Error('offline')), true, false);
    expect(snack.mock.calls).toEqual([FAILED]);
  });
});
