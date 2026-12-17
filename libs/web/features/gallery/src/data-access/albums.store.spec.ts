import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumsApi } from './albums-api';
import { AlbumsStore } from './albums.store';
import { anAlbum } from './testing';

describe('AlbumsStore', () => {
  let api: { list: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = {
      list: vi.fn(async () => [anAlbum('b'), anAlbum('a')]),
      create: vi.fn(async (input: { title: string }) => anAlbum('c', { title: input.title })),
    };
    TestBed.configureTestingModule({
      providers: [AlbumsStore, { provide: AlbumsApi, useValue: api }],
    });
  });

  it('loads the albums', async () => {
    const store = TestBed.inject(AlbumsStore);
    expect(store.status()).toBe('loading');
    await store.load();
    expect(store.status()).toBe('ready');
    expect(store.albums().map((a) => a.id)).toEqual(['b', 'a']);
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
