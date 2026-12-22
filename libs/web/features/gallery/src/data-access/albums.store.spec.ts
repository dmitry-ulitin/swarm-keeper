import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '@swarm-keeper/web-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumsApi } from './albums-api';
import { AlbumsStore } from './albums.store';
import { anAlbum } from './testing';

describe('AlbumsStore', () => {
  let api: { list: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
  const family = signal({ id: 'f1' });

  beforeEach(() => {
    TestBed.resetTestingModule();
    family.set({ id: 'f1' });
    api = {
      list: vi.fn(async () => [anAlbum('b'), anAlbum('a')]),
      create: vi.fn(async (input: { title: string }) => anAlbum('c', { title: input.title })),
    };
    TestBed.configureTestingModule({
      providers: [
        AlbumsStore,
        { provide: AlbumsApi, useValue: api },
        { provide: AuthService, useValue: { user: () => ({ id: 'u1' }), activeFamily: family } },
      ],
    });
  });

  it('loads the albums', async () => {
    const store = TestBed.inject(AlbumsStore);
    expect(store.status()).toBe('loading');
    await store.load();
    expect(store.status()).toBe('ready');
    expect(store.albums().map((a) => a.id)).toEqual(['b', 'a']);
  });

  it('forgets the albums when the family changes, late answers included', async () => {
    const store = TestBed.inject(AlbumsStore);
    TestBed.tick();
    await store.load();
    let answer!: (albums: unknown[]) => void;
    api.list.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const late = store.load();
    family.set({ id: 'f2' });
    TestBed.tick();
    expect(store.albums()).toEqual([]);
    expect(store.status()).toBe('loading');
    answer([anAlbum('old')]);
    await late;
    expect(store.albums()).toEqual([]);
  });

  it('a failed load is an error', async () => {
    api.list.mockRejectedValueOnce({ status: 500 });
    const store = TestBed.inject(AlbumsStore);
    await store.load();
    expect(store.status()).toBe('error');
  });

  it('puts a created album first', async () => {
    const store = TestBed.inject(AlbumsStore);
    await store.load();
    const made = await store.create({ title: 'Trip', visibility: 'family' });
    expect(made.title).toBe('Trip');
    expect(api.create).toHaveBeenCalledWith({ title: 'Trip', visibility: 'family' });
    expect(store.albums().map((a) => a.id)).toEqual(['c', 'b', 'a']);
  });
});
