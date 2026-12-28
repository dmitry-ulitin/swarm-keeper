import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TagsApi, allTagsResource } from './tags-api';

describe('TagsApi', () => {
  function setUp() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return { api: TestBed.inject(TagsApi), http: TestBed.inject(HttpTestingController) };
  }

  it('lists, counts, changes and renames', async () => {
    const { api, http } = setUp();
    const list = api.list();
    http.expectOne({ method: 'GET', url: '/api/v1/tags' }).flush({ tags: [] });
    expect(await list).toEqual({ tags: [] });

    void api.counts(['a', 'b']);
    const counts = http.expectOne({ method: 'POST', url: '/api/v1/assets/tags/counts' });
    expect(counts.request.body).toEqual({ ids: ['a', 'b'] });

    const change = api.change(['a'], { add: ['Дача'], remove: ['Лето'] });
    const req = http.expectOne({ method: 'POST', url: '/api/v1/assets/tags' });
    expect(req.request.body).toEqual({ ids: ['a'], add: ['Дача'], remove: ['Лето'] });
    const answer = { added: [{ name: 'Дача', ids: ['a'] }], removed: [] };
    req.flush(answer);
    expect(await change).toEqual(answer);

    void api.rename('Дача', 'Огород');
    const rename = http.expectOne({ method: 'POST', url: '/api/v1/tags/rename' });
    expect(rename.request.body).toEqual({ from: 'Дача', to: 'Огород' });
  });

  it('as a resource begins with an empty list', () => {
    const { http } = setUp();
    const tags = TestBed.runInInjectionContext(() => allTagsResource());
    expect(tags.value()).toEqual({ tags: [] });
    TestBed.tick();
    http.expectOne('/api/v1/tags').flush({ tags: [] });
  });
});
