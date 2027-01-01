import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, provideWebCore } from '@swarm-keeper/web-core';
import { Subject, firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Album, AlbumsApi, WordChanges } from '../data-access';
import { AddToAlbumDialog, SharePrivateDialog } from '../ui';
import { AddToAlbum } from './add-to-album';
import { anAlbum, fileLoader } from './testing';

class FakeAlbumsApi {
  albums: Album[] = [
    anAlbum('fam', { title: 'Summer', visibility: 'family' }),
    anAlbum('mine', { title: 'Mine', visibility: 'private' }),
    anAlbum('theirs', { title: 'Not mine', visibility: 'family', canAdd: false }),
  ];
  list = vi.fn(async () => this.albums);
  create = vi.fn(async (input: { title: string; visibility: 'private' | 'family' }) =>
    anAlbum('new', input),
  );
  add = vi.fn(async (_id: string, ids: string[], share: boolean) => ({
    added: ids.length,
    alreadyThere: 0,
    shared: share ? ids.filter((id) => id.startsWith('p')) : [],
  }));
}

describe('AddToAlbum', () => {
  let api: FakeAlbumsApi;
  let answers: unknown[];
  let dialog: ReturnType<typeof vi.fn<(c: unknown, config: { data: unknown }) => unknown>>;
  let snack: ReturnType<typeof vi.fn>;
  let open: Subject<void>;
  const alone = signal(false);
  const loadError = signal(false);
  /** /me asked again. */
  const refresh = vi.fn<() => Promise<void>>();

  beforeEach(async () => {
    TestBed.resetTestingModule();
    api = new FakeAlbumsApi();
    answers = [];
    alone.set(false);
    loadError.set(false);
    refresh.mockReset();
    open = new Subject<void>();
    dialog = vi.fn(() => ({ afterClosed: () => of(answers.shift()) }));
    snack = vi.fn(() => ({ onAction: () => open }));
    TestBed.configureTestingModule({
      providers: [
        provideWebCore(),
        provideRouter([]),
        fileLoader,
        provideTranslocoScope('gallery'),
        { provide: AlbumsApi, useValue: api },
        { provide: AuthService, useValue: { personal: alone, loadError, refresh } },
        { provide: MatDialog, useValue: { open: dialog } },
        { provide: MatSnackBar, useValue: { open: snack } },
      ],
    });
    TestBed.inject(AppearanceService).setLang('en');
    // The gallery pages that run the flow have loaded their scope by then.
    await firstValueFrom(TestBed.inject(TranslocoService).load('gallery/en'));
  });

  const run = (items: { id: string; ownPrivate: boolean }[]) =>
    TestBed.inject(AddToAlbum).run(items);

  it('tells a search when photos were added, also when only some were', async () => {
    const told = vi.fn();
    TestBed.runInInjectionContext(() => TestBed.inject(WordChanges).listen(told));
    answers = [undefined, { albumId: 'mine' }, { albumId: 'mine' }, { albumId: 'mine' }];
    const one = [{ id: 'a', ownPrivate: false }];
    await run(one);
    expect(told).not.toHaveBeenCalled();
    api.add.mockRejectedValueOnce({ status: 500 });
    await run(one);
    expect(told).not.toHaveBeenCalled();
    await run(one);
    expect(told).toHaveBeenCalledTimes(1);
    const added = api.add.getMockImplementation()!;
    api.add.mockImplementationOnce(added).mockRejectedValueOnce({ status: 500 });
    await run(Array.from({ length: 501 }, (_, i) => ({ id: `a${i}`, ownPrivate: false })));
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('offers only the albums the caller may add to', async () => {
    answers = [undefined];
    expect(await run([{ id: 'a', ownPrivate: false }])).toBeNull();
    expect(dialog.mock.calls[0]?.[0]).toBe(AddToAlbumDialog);
    const data = dialog.mock.calls[0]?.[1].data as { albums: Album[] };
    expect(data.albums.map((a) => a.id)).toEqual(['fam', 'mine']);
    expect(api.add).not.toHaveBeenCalled();
  });

  it('asks to share when the target is family and some are own private', async () => {
    answers = [{ albumId: 'fam' }, 'share'];
    const result = await run([
      { id: 'p1', ownPrivate: true },
      { id: 'a', ownPrivate: false },
    ]);
    expect(dialog.mock.calls[1]?.[0]).toBe(SharePrivateDialog);
    expect(dialog.mock.calls[1]?.[1]).toEqual({ data: { count: 1, mode: 'add' } });
    expect(api.add).toHaveBeenCalledWith('fam', ['p1', 'a'], true);
    expect(result).toEqual({ albumId: 'fam', shared: ['p1'], complete: true });
  });

  it('share sends share:true and returns the ids made family', async () => {
    answers = [{ albumId: 'fam' }, 'share'];
    const result = await run([{ id: 'p1', ownPrivate: true }]);
    expect(api.add).toHaveBeenCalledWith('fam', ['p1'], true);
    expect(result).toEqual({ albumId: 'fam', shared: ['p1'], complete: true });
  });

  it('cancelling the share question adds nothing', async () => {
    answers = [{ albumId: 'fam' }, undefined];
    expect(await run([{ id: 'p1', ownPrivate: true }])).toBeNull();
    expect(api.add).not.toHaveBeenCalled();
  });

  it('asks before a new album is made, so that cancelling leaves no empty one', async () => {
    const create = { title: 'Trip', visibility: 'family' as const };
    answers = [{ create }, undefined, { create }, 'share'];
    const items = [{ id: 'p1', ownPrivate: true }];
    expect(await run(items)).toBeNull();
    expect(api.create).not.toHaveBeenCalled();
    expect(await run(items)).toMatchObject({ albumId: 'new', shared: ['p1'] });
    expect(api.create).toHaveBeenCalledExactlyOnceWith(create);
  });

  it('no question for a private album', async () => {
    answers = [{ albumId: 'mine' }];
    await run([{ id: 'p1', ownPrivate: true }]);
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(api.add).toHaveBeenCalledWith('mine', ['p1'], false);
  });

  it('creates the album first when chosen', async () => {
    answers = [{ create: { title: 'Trip', visibility: 'private' } }];
    const result = await run([{ id: 'a', ownPrivate: false }]);
    expect(api.create).toHaveBeenCalledWith({ title: 'Trip', visibility: 'private' });
    expect(api.add).toHaveBeenCalledWith('new', ['a'], false);
    expect(result?.albumId).toBe('new');
  });

  it('splits 600 ids into requests of 500', async () => {
    answers = [{ albumId: 'mine' }];
    const items = Array.from({ length: 600 }, (_, i) => ({ id: `a${i}`, ownPrivate: false }));
    await run(items);
    expect(api.add.mock.calls.map((call) => call[1].length)).toEqual([500, 100]);
  });

  it('says where they went, and Open goes to the album', async () => {
    answers = [{ albumId: 'fam' }];
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await run([
      { id: 'a', ownPrivate: false },
      { id: 'b', ownPrivate: false },
    ]);
    expect(snack).toHaveBeenCalledWith('2 photos added to «Summer»', 'Open', { duration: 8000 });
    open.next();
    expect(navigate).toHaveBeenCalledWith(['/albums', 'fam']);
  });

  it('a later request fails: tells which photos the family sees already', async () => {
    answers = [{ albumId: 'fam' }, 'share'];
    const added = api.add.getMockImplementation()!;
    api.add.mockImplementationOnce(added).mockRejectedValueOnce(new Error('offline'));
    const items = Array.from({ length: 501 }, (_, i) => ({ id: `p${i}`, ownPrivate: true }));
    const outcome = await run(items);
    expect(outcome).toEqual({
      albumId: 'fam',
      shared: items.slice(0, 500).map((item) => item.id),
      complete: false,
    });
    expect(snack).toHaveBeenCalledTimes(1);
    expect(snack.mock.calls[0]![1]).toBeUndefined();
  });

  it('a failure says so', async () => {
    answers = [{ albumId: 'fam' }];
    api.add.mockRejectedValueOnce({ status: 500 });
    expect(await run([{ id: 'a', ownPrivate: false }])).toBeNull();
    expect(snack).toHaveBeenCalledWith('Could not add to the album. Try again', undefined, {
      duration: 8000,
    });
  });

  it('in a personal archive nothing is asked, and a family album left there makes them the family’s', async () => {
    alone.set(true);
    answers = [{ albumId: 'fam' }];
    const outcome = await run([{ id: 'p1', ownPrivate: true }]);
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(dialog.mock.calls[0]?.[1].data).toMatchObject({ personal: true });
    expect(api.add).toHaveBeenCalledWith('fam', ['p1'], true);
    expect(outcome).toEqual({ albumId: 'fam', shared: ['p1'], complete: true });

    answers = [{ albumId: 'mine' }];
    await run([{ id: 'p1', ownPrivate: true }]);
    expect(api.add).toHaveBeenLastCalledWith('mine', ['p1'], false);
  });

  it.each([
    ['a relative has joined since', () => alone.set(false)],
    ['nobody can say whether one has', () => loadError.set(true)],
  ])('asks after all in what was a personal archive when %s', async (_, found) => {
    alone.set(true);
    refresh.mockImplementation(async () => found());
    answers = [{ albumId: 'fam' }, undefined];
    expect(await run([{ id: 'p1', ownPrivate: true }])).toBeNull();
    expect(dialog).toHaveBeenCalledTimes(2);
    expect(api.add).not.toHaveBeenCalled();
  });
});
