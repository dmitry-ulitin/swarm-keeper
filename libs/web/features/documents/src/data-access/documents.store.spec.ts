import { TestBed } from '@angular/core/testing';
import type { DocumentPage } from '@swarm-keeper/api-client';
import { UploadHub } from '@swarm-keeper/web-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentsApi, type DocumentQuery } from './documents-api';
import { DocumentsStore } from './documents.store';
import { doc } from './testing';

class FakeApi {
  pages: Record<string, DocumentPage> = {
    first: { items: [doc('a'), doc('b')], nextCursor: null },
  };
  list = vi.fn(async (query: DocumentQuery = {}) => this.pages[query.cursor ?? 'first']!);
  tags = vi.fn(async () => ({ tags: [{ name: 'Паспорт', count: 2 }] }));
}

describe('DocumentsStore', () => {
  let api: FakeApi;

  function setup() {
    TestBed.configureTestingModule({
      providers: [DocumentsStore, { provide: DocumentsApi, useValue: api }],
    });
    return TestBed.inject(DocumentsStore);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeApi();
  });

  it('loads the first page and the tags', async () => {
    const store = setup();
    await store.load();
    expect(store.items().map((d) => d.id)).toEqual(['a', 'b']);
    expect(store.tags()).toEqual([{ name: 'Паспорт', count: 2 }]);
    expect(store.status()).toBe('ready');
  });

  it('appends the next page', async () => {
    api.pages['first']!.nextCursor = 'n';
    api.pages['n'] = { items: [doc('c')], nextCursor: null };
    const store = setup();
    await store.load();
    await store.loadMore();
    expect(api.list).toHaveBeenLastCalledWith({ cursor: 'n', tag: null, person: null, q: '' });
    expect(store.items().map((d) => d.id)).toEqual(['a', 'b', 'c']);
    expect(store.nextCursor()).toBeNull();
  });

  it('a filter starts over from the first page', async () => {
    api.pages['first']!.nextCursor = 'n';
    const store = setup();
    await store.load();
    await store.setTag('Паспорт');
    expect(api.list).toHaveBeenLastCalledWith({
      cursor: null,
      tag: 'Паспорт',
      person: null,
      q: '',
    });
    await store.setPerson('p1');
    await store.setQuery('  свид ');
    expect(api.list).toHaveBeenLastCalledWith({
      cursor: null,
      tag: 'Паспорт',
      person: 'p1',
      q: 'свид',
    });
    await store.setTag(null);
    expect(store.tag()).toBeNull();
    expect(store.filtered()).toBe(true);
  });

  it('drops a page that answers after a newer filter', async () => {
    let release!: () => void;
    api.list.mockImplementationOnce(
      () => new Promise((ok) => (release = () => ok({ items: [doc('old')], nextCursor: null }))),
    );
    const store = setup();
    const first = store.load();
    await store.setTag('x');
    release();
    await first;
    expect(store.items().map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('reports a failed load', async () => {
    api.list.mockRejectedValueOnce(new Error('offline'));
    const store = setup();
    await store.load();
    expect(store.status()).toBe('error');
  });

  it('removes documents locally', async () => {
    const store = setup();
    await store.load();
    store.removeLocally(['a']);
    expect(store.items().map((d) => d.id)).toEqual(['b']);
  });

  it('reloads when an upload finishes', async () => {
    const store = setup();
    await store.load();
    expect(api.list).toHaveBeenCalledTimes(1);
    TestBed.inject(UploadHub).notifyChanged();
    TestBed.tick();
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });
});
