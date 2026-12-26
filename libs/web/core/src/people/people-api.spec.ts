import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PeopleApi } from './people-api';

describe('PeopleApi', () => {
  function setUp() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return { api: TestBed.inject(PeopleApi), http: TestBed.inject(HttpTestingController) };
  }

  it('searches with q, and asks for everyone without it', async () => {
    const { api, http } = setUp();
    void api.list();
    http.expectOne('/api/v1/people').flush({ people: [] });
    void api.list('+7 916');
    const { params } = http.expectOne((r) => r.url === '/api/v1/people').request;
    expect(params.get('q')).toBe('+7 916');
    // A bare plus would reach the server as a space.
    expect(params.toString()).toContain('%2B7');
  });

  it('gives a card to an account', async () => {
    const { api, http } = setUp();
    const done = api.setAccount('p1', 'u1');
    const req = http.expectOne({ method: 'PUT', url: '/api/v1/people/p1/account' });
    expect(req.request.body).toEqual({ userId: 'u1' });
    req.flush({ id: 'p1' });
    expect(await done).toEqual({ id: 'p1' });
  });
});
