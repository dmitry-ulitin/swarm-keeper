import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { AuthService } from '@swarm-keeper/web-core';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumsApi, type HoldingAlbum } from '../data-access';
import { LeaveAlbumsDialog } from '../ui';
import { HidePhotos } from './hide-photos';

const holding = (id: string, ...assetIds: string[]): HoldingAlbum => ({
  ...{ id, title: `Album ${id}`, assetIds },
});
const many = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`);

describe('HidePhotos', () => {
  const api = {
    holding: vi.fn<(ids: string[]) => Promise<HoldingAlbum[]>>(),
    add: vi.fn<(id: string, ids: string[], share: boolean) => Promise<unknown>>(),
  };
  const permissions = signal<string[]>([]);
  let answer: unknown;
  const dialog = vi.fn<(component: unknown, config: unknown) => object>(() => ({
    afterClosed: () => of(answer),
  }));
  let hider: HidePhotos;

  beforeEach(() => {
    vi.clearAllMocks();
    api.holding.mockResolvedValue([]);
    permissions.set(['album:create']);
    answer = true;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: AlbumsApi, useValue: api },
        { provide: AuthService, useValue: { permissions } },
        { provide: MatDialog, useValue: { open: dialog } },
      ],
    });
    hider = TestBed.inject(HidePhotos);
  });

  it('asks nothing about photos that are in no family album', async () => {
    expect(await hider.ask(['a'])).toEqual([]);
    expect(api.holding).toHaveBeenCalledExactlyOnceWith(['a']);
    expect(dialog).not.toHaveBeenCalled();
  });

  it('names the albums and how many photos leave them', async () => {
    const albums = [holding('x', 'a', 'b'), holding('y', 'b')];
    api.holding.mockResolvedValue(albums);
    expect(await hider.ask(['a', 'b', 'c'])).toEqual(albums);
    expect(dialog).toHaveBeenCalledExactlyOnceWith(LeaveAlbumsDialog, {
      data: { count: 2, titles: ['Album x', 'Album y'] },
    });
  });

  it('is cancelled by any other answer', async () => {
    api.holding.mockResolvedValue([holding('x', 'a')]);
    for (answer of [false, undefined]) expect(await hider.ask(['a'])).toBeNull();
  });

  it('asks once about more than 500 photos', async () => {
    api.holding
      .mockResolvedValueOnce([holding('x', 'p1'), holding('y', 'p2')])
      .mockResolvedValueOnce([holding('x', 'p500')]);
    const albums = [holding('x', 'p1', 'p500'), holding('y', 'p2')];
    expect(await hider.ask(many(501))).toEqual(albums);
    expect(api.holding.mock.calls.map(([ids]) => ids.length)).toEqual([500, 1]);
    expect(dialog).toHaveBeenCalledExactlyOnceWith(LeaveAlbumsDialog, {
      data: { count: 3, titles: ['Album x', 'Album y'] },
    });
  });

  it('puts back only what was hidden, 500 at a time', async () => {
    const ids = many(501);
    await hider.putBack([holding('x', ...ids, 'other'), holding('y', 'other')], ids);
    expect(api.add.mock.calls.map(([id, part, share]) => [id, part.length, share])).toEqual([
      ['x', 500, false],
      ['x', 1, false],
    ]);
  });

  it('tries every album, and fails when one of them did', async () => {
    api.add.mockRejectedValueOnce({ status: 404 });
    const albums = [holding('gone', 'a'), holding('y', 'a')];
    await expect(hider.putBack(albums, ['a'])).rejects.toEqual({ status: 404 });
    expect(api.add).toHaveBeenLastCalledWith('y', ['a'], false);
  });

  it('can put back what left albums only for who may add to them', () => {
    expect(hider.canPutBack([holding('x', 'a')])).toBe(true);
    permissions.set(['asset:update']);
    expect(hider.canPutBack([holding('x', 'a')])).toBe(false);
    expect(hider.canPutBack([])).toBe(true);
  });
});
