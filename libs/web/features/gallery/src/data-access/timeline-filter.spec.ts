import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TimelineApi } from './timeline-api';
import {
  FILTER_SECTIONS,
  NO_FILTER,
  activeConditions,
  filterParams,
  filterQuery,
  parseFilter,
  sameFilter,
} from './timeline-filter';
import { ViewerApi } from './viewer-api';

const from = (query: string) => parseFilter(new URLSearchParams(query));

describe('timeline filter', () => {
  it('reads the address and writes it back', () => {
    const filter = from('favorite=yes&show=private&uploaded=week&kind=video');
    const all = { favorite: 'yes', show: 'private', uploaded: 'week', kind: 'video' };
    expect(filter).toEqual(all);
    expect(filterParams(filter)).toEqual(all);
    expect(filterParams(NO_FILTER)).toEqual({
      favorite: null,
      show: null,
      uploaded: null,
      kind: null,
    });
  });

  it('ignores what it does not know', () => {
    expect(from('favorite=true&show=all&uploaded=&kind=document&person=1')).toEqual(NO_FILTER);
    expect(from('')).toEqual(NO_FILTER);
  });

  it('alone, "Whose" is not read from the address, and the rest is', () => {
    const params = new URLSearchParams('favorite=yes&show=private&kind=photo');
    expect(parseFilter(params, true)).toEqual({ ...NO_FILTER, favorite: 'yes', kind: 'photo' });
  });

  it('every choice of the panel is read back from the address', () => {
    for (const { key, values } of FILTER_SECTIONS) {
      for (const value of values) expect(from(`${key}=${value}`)[key]).toBe(value);
    }
  });

  it('turns conditions into request parameters', () => {
    const now = new Date('2026-12-25T12:00:00.000Z');
    const query = (text: string) => filterQuery(from(text), now);
    expect(query('')).toEqual({});
    expect(query('show=mine')).toEqual({ owner: 'me' });
    expect(query('favorite=yes')).toEqual({ favorite: true });
    expect(query('show=private&kind=photo')).toEqual({ visibility: 'private', kind: 'photo' });
    expect(query('uploaded=day')).toEqual({ uploadedAfter: '2026-12-24T12:00:00.000Z' });
    expect(query('uploaded=week')).toEqual({ uploadedAfter: '2026-12-18T12:00:00.000Z' });
    expect(query('uploaded=month')).toEqual({ uploadedAfter: '2026-11-25T12:00:00.000Z' });
  });

  it('lists the conditions that are on in the panel’s order', () => {
    expect(activeConditions(from('kind=video&show=mine&favorite=yes'))).toEqual([
      { key: 'favorite', value: 'yes' },
      { key: 'show', value: 'mine' },
      { key: 'kind', value: 'video' },
    ]);
    expect(activeConditions(NO_FILTER)).toEqual([]);
  });

  it('tells filters apart by every condition', () => {
    const one = from('favorite=yes&show=mine&uploaded=day&kind=photo');
    expect(sameFilter(one, { ...one })).toBe(true);
    for (const { key } of FILTER_SECTIONS) {
      expect(sameFilter(one, { ...one, [key]: null })).toBe(false);
    }
  });

  it('goes with the summary, the months and the timeline’s neighbours, not an album’s', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    const timeline = TestBed.inject(TimelineApi);
    const viewer = TestBed.inject(ViewerApi);
    void timeline.summary({ owner: 'me', favorite: true });
    void timeline.monthPage('2024-03', null, { kind: 'video' });
    void viewer.neighbors('a', null, { visibility: 'private' });
    void viewer.neighbors('a', 'album', { visibility: 'private' });
    http.expectOne('/api/v1/timeline/summary?owner=me&favorite=true');
    http.expectOne('/api/v1/timeline?month=2024-03&limit=500&kind=video');
    http.expectOne('/api/v1/assets/a/neighbors?visibility=private');
    http.expectOne('/api/v1/albums/album/assets/a/neighbors');
  });
});
