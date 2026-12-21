import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { DownloadHub, type DownloadTarget } from './download-hub';

describe('DownloadHub', () => {
  it('hands each request to whoever listens', () => {
    const hub = TestBed.inject(DownloadHub);
    const got: DownloadTarget[] = [];
    const sub = hub.requests.subscribe((t) => got.push(t));
    hub.request({ assetIds: ['a', 'b'] });
    hub.request({ albumId: 'x' });
    sub.unsubscribe();
    expect(got).toEqual([{ assetIds: ['a', 'b'] }, { albumId: 'x' }]);
  });
});
