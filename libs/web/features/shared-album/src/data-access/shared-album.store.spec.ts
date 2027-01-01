import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { GuestAlbum, GuestItem } from '@swarm-keeper/api-client';
import { describe, expect, it } from 'vitest';
import { SharedAlbumStore } from './shared-album.store';

const album = (title: string): GuestAlbum => ({
  title,
  count: 3,
  firstDay: null,
  lastDay: null,
  cover: null,
  tooLarge: false,
});

const item = (id: string): GuestItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  mime: 'image/jpeg',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  pictureVersion: 0,
  video: null,
});

const page = (ids: string[], nextCursor: string | null = null) => ({
  items: ids.map(item),
  nextCursor,
});

const ERROR = { code: 'NOT_FOUND', params: {} };

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), SharedAlbumStore],
  });
  const store = TestBed.inject(SharedAlbumStore);
  const http = TestBed.inject(HttpTestingController);
  const ids = () => store.items().map((one) => one.id);
  /** Opens the album with a first page that has another after it. */
  const opened = async () => {
    const opening = store.open('abc');
    http.expectOne('/api/v1/links/abc').flush(album('Baikal'));
    http.expectOne('/api/v1/links/abc/items').flush(page(['a', 'b'], 'c1'));
    await opening;
  };
  return { store, http, ids, opened };
}

/** What was answered has been taken in. */
const settled = () => new Promise((resolve) => setTimeout(resolve));

describe('SharedAlbumStore', () => {
  it('reads the album and its photos, then page by page', async () => {
    const { store, http, ids, opened } = setup();
    expect(store.status()).toBe('loading');
    await opened();
    expect(store.status()).toBe('ready');
    expect(store.album()?.title).toBe('Baikal');
    expect(ids()).toEqual(['a', 'b']);

    const more = store.loadMore();
    // Asked for twice, read once.
    void store.loadMore();
    http.expectOne('/api/v1/links/abc/items?cursor=c1').flush(page(['c']));
    await more;
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(store.nextCursor()).toBeNull();
    await store.loadMore();
    http.verify();
  });

  it('puts the secret into the address whole, whatever is in it', async () => {
    const { store, http } = setup();
    void store.open('a/b?c»');
    http.expectOne('/api/v1/links/a%2Fb%3Fc%C2%BB');
    http.expectOne('/api/v1/links/a%2Fb%3Fc%C2%BB/items');
    http.verify();
  });

  it('a 404 means that there is no such album', async () => {
    const { store, http } = setup();
    const opening = store.open('abc');
    http.expectOne('/api/v1/links/abc/items');
    http.expectOne('/api/v1/links/abc').flush(ERROR, { status: 404, statusText: 'No' });
    await opening;
    expect(store.status()).toBe('missing');
  });

  it('anything else can be tried again', async () => {
    const { store, http } = setup();
    const opening = store.open('abc');
    http.expectOne('/api/v1/links/abc/items');
    http.expectOne('/api/v1/links/abc').error(new ProgressEvent('error'));
    await opening;
    expect(store.status()).toBe('error');

    const again = store.reload();
    expect(store.status()).toBe('loading');
    http.expectOne('/api/v1/links/abc').flush(album('Baikal'));
    http.expectOne('/api/v1/links/abc/items').flush(page(['a']));
    await again;
    expect(store.status()).toBe('ready');
  });

  // A 400 is about the cursor, not the link.
  it.each([400, 503])(
    'keeps the photos when the next page answers %i, and reads it when asked again',
    async (status) => {
      const { store, http, ids, opened } = setup();
      await opened();
      const more = store.loadMore();
      http.expectOne('/api/v1/links/abc/items?cursor=c1').flush(null, { status, statusText: 'No' });
      await more;
      expect(store.status()).toBe('error');
      expect(ids()).toEqual(['a', 'b']);

      const again = store.loadMore();
      expect(store.status()).toBe('ready');
      http.expectOne('/api/v1/links/abc/items?cursor=c1').flush(page(['c']));
      await again;
      expect(ids()).toEqual(['a', 'b', 'c']);
    },
  );

  it('shows nothing of an album closed while its next page was read', async () => {
    const { store, http, ids, opened } = setup();
    await opened();
    const more = store.loadMore();
    http
      .expectOne('/api/v1/links/abc/items?cursor=c1')
      .flush(ERROR, { status: 404, statusText: 'No' });
    await more;
    expect(store.status()).toBe('missing');
    expect(store.album()).toBeNull();
    expect(ids()).toEqual([]);
    expect(store.nextCursor()).toBeNull();
  });

  it('drops the answers for a link no longer open', async () => {
    const { store, http, ids, opened } = setup();
    await opened();
    const late = store.loadMore();
    const old = http.expectOne('/api/v1/links/abc/items?cursor=c1');
    const opening = store.open('xyz');
    expect(store.album()).toBeNull();
    expect(ids()).toEqual([]);
    old.flush(page(['c']));
    await late;
    http.expectOne('/api/v1/links/xyz').flush(album('Altai'));
    http.expectOne('/api/v1/links/xyz/items').flush(page(['x'], 'c2'));
    await opening;
    expect(store.album()?.title).toBe('Altai');
    expect(ids()).toEqual(['x']);
    // The page read for the old link does not hold up the new one's.
    void store.loadMore();
    http.expectOne('/api/v1/links/xyz/items?cursor=c2');
  });

  describe('reads the album anew', () => {
    it('as far as it was read, and changes what is shown at once', async () => {
      const { store, http, ids, opened } = setup();
      await opened();
      const more = store.loadMore();
      http.expectOne('/api/v1/links/abc/items?cursor=c1').flush(page(['c', 'd'], 'c2'));
      await more;

      const again = store.refresh();
      http.expectOne('/api/v1/links/abc').flush(album('Baikal 2'));
      // The album is there, which is told before its photos are read.
      expect(await again).toBe('ready');
      // Nothing is read beside them.
      void store.loadMore();
      http.expectOne('/api/v1/links/abc/items').flush(page(['a', 'c'], 'c3'));
      await settled();
      expect(store.status()).toBe('ready');
      expect(ids()).toEqual(['a', 'b', 'c', 'd']);
      http.expectOne('/api/v1/links/abc/items?cursor=c3').flush(page(['d', 'e'], 'c4'));
      await settled();
      expect(store.album()?.title).toBe('Baikal 2');
      expect(ids()).toEqual(['a', 'c', 'd', 'e']);
      http.verify();
      void store.loadMore();
      http.expectOne('/api/v1/links/abc/items?cursor=c4');
    });

    it('and shows nothing of a closed one', async () => {
      const { store, http, ids, opened } = setup();
      await opened();
      const again = store.refresh();
      http.expectOne('/api/v1/links/abc').flush(ERROR, { status: 404, statusText: 'No' });
      expect(await again).toBe('missing');
      expect(store.status()).toBe('missing');
      expect(ids()).toEqual([]);
      http.verify();
    });

    it('nor of one closed while its photos were read', async () => {
      const { store, http, ids, opened } = setup();
      await opened();
      const again = store.refresh();
      http.expectOne('/api/v1/links/abc').flush(album('Baikal'));
      await again;
      http.expectOne('/api/v1/links/abc/items').flush(ERROR, { status: 404, statusText: 'No' });
      await settled();
      expect(store.status()).toBe('missing');
      expect(ids()).toEqual([]);
    });

    it('and keeps what is shown when it does not come', async () => {
      const { store, http, ids, opened } = setup();
      await opened();
      let again = store.refresh();
      http.expectOne('/api/v1/links/abc').error(new ProgressEvent('error'));
      expect(await again).toBe('error');
      again = store.refresh();
      http.expectOne('/api/v1/links/abc').flush(album('Baikal 2'));
      expect(await again).toBe('ready');
      http.expectOne('/api/v1/links/abc/items').error(new ProgressEvent('error'));
      await settled();
      expect(store.status()).toBe('ready');
      expect(ids()).toEqual(['a', 'b']);
      void store.loadMore();
      http.expectOne('/api/v1/links/abc/items?cursor=c1');
    });

    it('but not while it is read for the first time', async () => {
      const { store, http } = setup();
      void store.open('abc');
      const again = store.refresh();
      http.expectOne('/api/v1/links/abc').flush(album('Baikal'));
      http.expectOne('/api/v1/links/abc/items').flush(page(['a']));
      expect(await again).toBe('ready');
      http.verify();
    });
  });
});
