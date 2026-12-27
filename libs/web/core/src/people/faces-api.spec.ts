import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { FacesApi } from './faces-api';

const ASKED = { group: 'p:p1', asOf: '2026-12-27T10:00:00.000Z', except: ['f3'] };

describe('FacesApi', () => {
  function setUp() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return { api: TestBed.inject(FacesApi), http: TestBed.inject(HttpTestingController) };
  }

  it('asks for groups with only what was given', () => {
    const { api, http } = setUp();
    void api.groups();
    http.expectOne({ method: 'GET', url: '/api/v1/faces/groups' });
    void api.groups({ rare: false, person: undefined });
    http.expectOne({ method: 'GET', url: '/api/v1/faces/groups' });
    void api.groups({ rare: true, person: 'p1', cursor: 'c', limit: 5 });
    http.expectOne({
      method: 'GET',
      url: '/api/v1/faces/groups?rare=true&person=p1&cursor=c&limit=5',
    });
  });

  it("pages through a group's faces, and asks for a photo's", () => {
    const { api, http } = setUp();
    void api.groupFaces('g:1');
    http.expectOne({ method: 'GET', url: '/api/v1/faces/groups/g%3A1/faces' });
    void api.groupFaces('g:1', 'next');
    http.expectOne({ method: 'GET', url: '/api/v1/faces/groups/g%3A1/faces?cursor=next' });
    void api.ofPhoto('a1');
    http.expectOne({ method: 'GET', url: '/api/v1/assets/a1/faces' });
  });

  it('answers about faces: the faces and the person in one body', async () => {
    const { api, http } = setUp();
    const answer = { actionId: 'x', count: 2, person: { id: 'p1', name: 'Валя' } };
    const named = api.name(ASKED, { name: 'Валя' });
    const name = http.expectOne({ method: 'POST', url: '/api/v1/faces/name' });
    expect(name.request.body).toEqual({ ...ASKED, name: 'Валя' });
    name.flush(answer);
    expect(await named).toEqual(answer);

    void api.name({ faceIds: ['f1'] }, { personId: 'p1' });
    const known = http.expectOne({ method: 'POST', url: '/api/v1/faces/name' });
    expect(known.request.body).toEqual({ faceIds: ['f1'], personId: 'p1' });

    void api.refuse(ASKED, 'p1');
    const refuse = http.expectOne({ method: 'POST', url: '/api/v1/faces/refuse' });
    expect(refuse.request.body).toEqual({ ...ASKED, personId: 'p1' });

    void api.remove({ faceIds: ['f1'] });
    const remove = http.expectOne({ method: 'POST', url: '/api/v1/faces/delete' });
    expect(remove.request.body).toEqual({ faceIds: ['f1'] });
  });

  it('undoes an answer, marks a face, and puts one on a card', () => {
    const { api, http } = setUp();
    void api.undo('x');
    http.expectOne({ method: 'POST', url: '/api/v1/faces/actions/x/undo' });
    const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    void api.mark('a1', box, { personId: 'p1' });
    const mark = http.expectOne({ method: 'POST', url: '/api/v1/assets/a1/faces' });
    expect(mark.request.body).toEqual({ ...box, personId: 'p1' });
    void api.useOnCard('p1', null);
    const use = http.expectOne({ method: 'PUT', url: '/api/v1/people/p1/face' });
    expect(use.request.body).toEqual({ faceId: null });
  });
});
