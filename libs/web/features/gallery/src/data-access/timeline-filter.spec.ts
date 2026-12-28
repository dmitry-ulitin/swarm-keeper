import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TimelineApi } from './timeline-api';
import {
  FILTER_SECTIONS,
  MAX_FILTER_TAGS,
  MAX_PEOPLE,
  NO_FILTER,
  activeConditions,
  allTagged,
  filterParams,
  filterQuery,
  narrows,
  parseFilter,
  sameFilter,
  withoutPlace,
} from './timeline-filter';
import { ViewerApi } from './viewer-api';

const from = (query: string) => parseFilter(new URLSearchParams(query));
const id = (n: number) => `01980000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const ids = (count: number) => Array.from({ length: count }, (_, n) => id(n));

describe('timeline filter', () => {
  it('reads the address and writes it back', () => {
    const filter = from(
      `favorite=yes&show=private&uploaded=week&kind=video&person=${id(1)},${id(2)}`,
    );
    const all = { favorite: 'yes', show: 'private', uploaded: 'week', kind: 'video' };
    expect(filter).toEqual({ ...all, person: [id(1), id(2)], tag: [], place: null, q: '' });
    const none = { tag: null, place: null, q: null };
    expect(filterParams(filter)).toEqual({ ...all, ...none, person: `${id(1)},${id(2)}` });
    expect(filterParams(NO_FILTER)).toEqual({
      favorite: null,
      show: null,
      uploaded: null,
      kind: null,
      person: null,
      tag: null,
      place: null,
      q: null,
    });
  });

  it('takes a place of the map, or none, and nothing else', () => {
    const place = '12.2048.1361_2049.1361';
    expect(from(`place=${place}`)).toEqual({ ...NO_FILTER, place });
    expect(from('place=none')).toEqual({ ...NO_FILTER, place: 'none' });
    for (const junk of ['', 'varenna', '25.0.0', '3.9.0', 'NONE', '3.1.0 ']) {
      expect(from(`place=${junk}`), junk).toEqual(NO_FILTER);
    }
    const filter = { ...NO_FILTER, place };
    expect(filterParams(filter)['place']).toBe(place);
    expect(filterQuery(filter, new Date())).toEqual({ place });
    expect(sameFilter(filter, { ...NO_FILTER, place })).toBe(true);
    expect(sameFilter(filter, { ...NO_FILTER, place: 'none' })).toBe(false);
    expect(activeConditions({ ...filter, kind: 'photo', tag: ['Дача'] })).toEqual([
      ...[
        { key: 'kind', value: 'photo' },
        { key: 'tag', value: 'Дача' },
      ],
      { key: 'place', value: place },
    ]);
    expect(narrows(filter)).toBe(true);
    expect(withoutPlace({ ...filter, q: 'дача' })).toEqual({ ...NO_FILTER, q: 'дача' });
  });

  it('takes people from one parameter or several, and drops junk, repeats and all past ten', () => {
    const people = (query: string) => from(query).person;
    expect(people(`person=${id(1)}`)).toEqual([id(1)]);
    expect(people(`person=${id(2)}&person=${id(1)},${id(3)}`)).toEqual([id(2), id(1), id(3)]);
    expect(people(`person=valya,,${id(1)}x, ${id(2)} ,${id(2)}`)).toEqual([id(2)]);
    const capital = '0198ABCD-0000-7000-8000-000000000001';
    expect(people(`person=${capital},${capital.toLowerCase()}`)).toEqual([capital.toLowerCase()]);
    expect(MAX_PEOPLE).toBe(10);
    expect(people(`person=junk,${id(0)},${ids(12).join()}`)).toEqual(ids(10));
  });

  it('tag repeats in the address, one value per tag, commas kept', () => {
    const filter = from('tag=Дача,+лето&tag=C%2B%2B');
    expect(filter).toEqual({ ...NO_FILTER, tag: ['Дача, лето', 'C++'] });
    expect(filterParams(filter)['tag']).toEqual(['Дача, лето', 'C++']);
    expect(filterQuery(filter, new Date())).toEqual({ tag: ['Дача, лето', 'C++'] });
    expect(activeConditions(filter)).toEqual([
      { key: 'tag', value: 'Дача, лето' },
      { key: 'tag', value: 'C++' },
    ]);
  });

  it('drops a second spelling, empty tags, those the server refuses, and more than 10', () => {
    const tags = (query: string) => from(query).tag;
    expect(tags('tag= Дача &tag=ДАЧА&tag=&tag=%20')).toEqual(['Дача']);
    expect(tags(`tag=${'x'.repeat(101)}&tag=a%00b&tag=${'y'.repeat(100)}`)).toEqual([
      'y'.repeat(100),
    ]);
    expect(MAX_FILTER_TAGS).toBe(10);
    expect(tags(Array.from({ length: 12 }, (_, n) => `tag=t${n}`).join('&'))).toHaveLength(10);
  });

  it('the same tags in another order or case are the same filter', () => {
    const one = from('tag=Дача&tag=Лето');
    expect(sameFilter(one, from('tag=лето&tag=ДАЧА'))).toBe(true);
    expect(sameFilter(one, from('tag=Дача'))).toBe(false);
    expect(sameFilter(one, from('tag=Дача&tag=Зима'))).toBe(false);
    expect(allTagged(['ДАЧА'], ['Лето', 'дача'])).toBe(true);
    expect(allTagged(['Дача', 'Зима'], ['Дача'])).toBe(false);
    expect(allTagged([], [])).toBe(true);
  });

  it('a search goes along with the conditions and is none of them', () => {
    const filter = from('q=%20 Дача, лето %20&kind=photo');
    expect(filter).toEqual({ ...NO_FILTER, kind: 'photo', q: 'Дача, лето' });
    expect(filterParams(filter)).toMatchObject({ kind: 'photo', q: 'Дача, лето' });
    expect(filterQuery(filter, new Date())).toEqual({ kind: 'photo', q: 'Дача, лето' });
    expect(filterQuery(NO_FILTER, new Date())).not.toHaveProperty('q');
    expect(activeConditions(filter)).toEqual([{ key: 'kind', value: 'photo' }]);
    expect(sameFilter(filter, from('q=Дача, лето&kind=photo'))).toBe(true);
    expect(sameFilter(filter, from('q=Дача&kind=photo'))).toBe(false);
    expect(narrows(NO_FILTER)).toBe(false);
    expect(narrows(from('q=дача'))).toBe(true);
    expect(narrows(from('kind=photo'))).toBe(true);
  });

  it('takes of a search what the server does', () => {
    expect(from('q=%00да%00ча').q).toBe('дача');
    expect(from(`q=${'x'.repeat(101)}`).q).toBe('x'.repeat(100));
    expect(from(`q=${'x'.repeat(99)}%20yy`).q).toBe('x'.repeat(99));
    expect(from('q=%20').q).toBe('');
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
    expect(query(`person=${id(1)},${id(2)}`)).toEqual({ person: [id(1), id(2)] });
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
    expect(activeConditions(from(`person=${id(2)},${id(1)}&kind=photo`))).toEqual([
      { key: 'kind', value: 'photo' },
      { key: 'person', value: id(2) },
      { key: 'person', value: id(1) },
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

  it('people are the same in any order', () => {
    const one = from(`person=${id(1)},${id(2)}`);
    expect(sameFilter(one, from(`person=${id(2)},${id(1)}`))).toBe(true);
    expect(sameFilter(one, from(`person=${id(1)}`))).toBe(false);
    expect(sameFilter(one, from(`person=${id(1)},${id(3)}`))).toBe(false);
    expect(sameFilter(from(''), one)).toBe(false);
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
    void timeline.monthPage('2024-02', null, { person: [id(1), id(2)] });
    void timeline.covers({ person: [id(1)] });
    void viewer.neighbors('b', null, { person: [id(1), id(2)] });
    void viewer.neighbors('a', null, { visibility: 'private' });
    void viewer.neighbors('a', 'album', { visibility: 'private' });
    http.expectOne('/api/v1/timeline/summary?owner=me&favorite=true');
    http.expectOne('/api/v1/timeline?month=2024-03&limit=500&kind=video');
    const both = `person=${id(1)}&person=${id(2)}`;
    http.expectOne(`/api/v1/timeline?month=2024-02&limit=500&${both}`);
    http.expectOne(`/api/v1/timeline/covers?person=${id(1)}`);
    http.expectOne(`/api/v1/assets/b/neighbors?${both}`);
    http.expectOne('/api/v1/assets/a/neighbors?visibility=private');
    http.expectOne('/api/v1/albums/album/assets/a/neighbors');
    void timeline.summary({ q: 'дача & лето' });
    void timeline.covers({ q: 'дача' });
    void viewer.neighbors('c', null, { q: 'дача' });
    http.expectOne(
      ({ params, url }) => url.endsWith('/summary') && params.get('q') === 'дача & лето',
    );
    http.expectOne(({ params, url }) => url.endsWith('/covers') && params.get('q') === 'дача');
    http.expectOne(({ params, url }) => url.endsWith('/c/neighbors') && params.get('q') === 'дача');
  });
});
