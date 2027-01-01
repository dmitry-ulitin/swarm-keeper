import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { GuestZip } from '@swarm-keeper/api-client';
import { OPEN_DOWNLOAD } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedAlbumStore } from './shared-album.store';
import { POLL_MS, ZipWait } from './zip-wait';

const LINK = '/api/v1/links/abc';
const ZIP = `${LINK}/zip`;

const aZip = (change: Partial<GuestZip> = {}): GuestZip => ({
  id: 'z1',
  status: 'queued',
  done: 0,
  total: 48,
  size: null,
  ...change,
});

function setup() {
  const opened: string[] = [];
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      SharedAlbumStore,
      ZipWait,
      { provide: OPEN_DOWNLOAD, useValue: (url: string) => opened.push(url) },
    ],
  });
  const zip = TestBed.inject(ZipWait);
  const store = TestBed.inject(SharedAlbumStore);
  const http = TestBed.inject(HttpTestingController);
  const flush = () => vi.advanceTimersByTimeAsync(0);
  /** Answers the one request under way, which must be this. */
  const answer = async (method: 'GET' | 'POST', url: string, body: object) => {
    http.expectOne({ method, url }).flush(body);
    await flush();
  };
  /** Status 0 is no network at all. */
  const refuse = async (method: 'GET' | 'POST', url: string, status: number, code?: string) => {
    const request = http.expectOne({ method, url });
    if (status === 0) request.error(new ProgressEvent('error'));
    else request.flush({ code, params: {} }, { status, statusText: 'No' });
    await flush();
  };
  const post = (body: Partial<GuestZip>) => answer('POST', ZIP, aZip(body));
  const get = (body: Partial<GuestZip>, id = 'z1') =>
    answer('GET', `${ZIP}/${id}`, aZip({ id, ...body }));
  const later = () => vi.advanceTimersByTimeAsync(POLL_MS);
  const start = () => void zip.start('abc');
  return { zip, store, http, opened, answer, refuse, post, get, later, start };
}

describe('ZipWait', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('downloads at once what is ready', async () => {
    const r = setup();
    r.start();
    expect(r.zip.state()).toBe('idle');
    await r.post({ status: 'ready', size: 10 });
    expect(r.opened).toEqual([`${ZIP}/z1/file`]);
    expect(r.zip.state()).toBe('idle');
    await r.later();
    r.http.verify();
  });

  it('waits with the progress, then downloads', async () => {
    const r = setup();
    r.start();
    await r.post({});
    expect(r.zip.state()).toBe('queued');
    // The next is asked 2 s after the answer came, and not before.
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    r.http.verify();
    await vi.advanceTimersByTimeAsync(1);
    const slow = r.http.expectOne(`${ZIP}/z1`);
    await r.later();
    await r.later();
    r.http.verify();
    slow.flush(aZip({ status: 'building', done: 30 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.zip.state()).toBe('building');
    expect(r.zip.progress()).toEqual({ done: 30, total: 48 });
    await r.later();
    await r.get({ status: 'ready', done: 48 });
    expect(r.zip.state()).toBe('idle');
    await r.later();
    r.http.verify();
    expect(r.opened).toEqual([`${ZIP}/z1/file`]);
  });

  it('asks anew when the album changed', async () => {
    const r = setup();
    r.start();
    await r.post({});
    await r.later();
    await r.get({ status: 'outdated' });
    expect(r.zip.state()).toBe('queued');
    await r.later();
    await r.post({ id: null, status: 'waiting', done: 3 });
    expect(r.zip.state()).toBe('queued');
    await r.later();
    await r.post({ id: 'z2', status: 'building', done: 1 });
    await r.later();
    await r.get({ status: 'ready' }, 'z2');
    expect(r.opened).toEqual([`${ZIP}/z2/file`]);
  });

  it('asks anew for a ZIP that has been cleared away', async () => {
    const r = setup();
    r.start();
    await r.post({ status: 'building' });
    await r.later();
    await r.refuse('GET', `${ZIP}/z1`, 404, 'NOT_FOUND');
    expect(r.zip.state()).toBe('building');
    await r.later();
    await r.post({ id: 'z2', status: 'ready' });
    expect(r.opened).toEqual([`${ZIP}/z2/file`]);
  });

  it('goes on after a moment offline', async () => {
    const r = setup();
    r.start();
    await r.refuse('POST', ZIP, 0);
    expect(r.zip.state()).toBe('queued');
    await r.later();
    await r.post({ status: 'building', done: 5 });
    await r.later();
    await r.refuse('GET', `${ZIP}/z1`, 502);
    expect(r.zip.state()).toBe('building');
    expect(r.zip.progress()).toEqual({ done: 5, total: 48 });
    await r.later();
    await r.get({ status: 'ready' });
    expect(r.opened).toHaveLength(1);
  });

  it('offers to try again when it failed', async () => {
    const r = setup();
    r.start();
    await r.post({});
    await r.later();
    await r.get({ status: 'failed' });
    expect(r.zip.state()).toBe('failed');
    await r.later();
    r.http.verify();
    r.start();
    expect(r.zip.state()).toBe('queued');
    await r.post({ id: 'z2', status: 'ready' });
    expect(r.opened).toEqual([`${ZIP}/z2/file`]);
  });

  it('Cancel only stops waiting', async () => {
    const r = setup();
    r.start();
    await r.post({});
    r.zip.stop();
    expect(r.zip.state()).toBe('idle');
    await r.later();
    r.http.verify();

    // An answer on its way when Cancel was pressed starts no download either.
    r.start();
    const late = r.http.expectOne(ZIP);
    r.zip.stop();
    late.flush(aZip({ status: 'ready' }));
    await r.later();
    expect(r.zip.state()).toBe('idle');
    expect(r.opened).toEqual([]);
    r.http.verify();
  });

  it('does not start a second wait', async () => {
    const r = setup();
    r.start();
    r.start();
    await r.post({});
    r.start();
    r.http.verify();
    await r.later();
    await r.get({});
  });

  it('says when the album is too large', async () => {
    const r = setup();
    r.start();
    await r.post({});
    await r.later();
    await r.get({ status: 'outdated' });
    await r.later();
    await r.refuse('POST', ZIP, 422, 'EXPORT_TOO_LARGE');
    expect(r.zip.state()).toBe('tooLarge');
    await r.later();
    r.http.verify();
  });

  it('reads the album anew when there is nothing left to pack', async () => {
    const r = setup();
    void r.store.open('abc');
    await r.answer('GET', LINK, { count: 1 });
    await r.answer('GET', `${LINK}/items`, { items: [], nextCursor: null });
    r.start();
    await r.refuse('POST', ZIP, 422, 'EXPORT_EMPTY');
    expect(r.zip.state()).toBe('idle');
    await r.answer('GET', LINK, { count: 0 });
    await r.answer('GET', `${LINK}/items`, { items: [], nextCursor: null });
    expect(r.store.album()?.count).toBe(0);
  });

  it('says when the link was closed meanwhile', async () => {
    const r = setup();
    r.start();
    await r.post({});
    await r.later();
    await r.refuse('GET', `${ZIP}/z1`, 404, 'NOT_FOUND');
    await r.later();
    await r.refuse('POST', ZIP, 404, 'NOT_FOUND');
    expect(r.zip.state()).toBe('missing');
    expect(r.store.status()).toBe('missing');
    await r.later();
    r.http.verify();
  });
});
