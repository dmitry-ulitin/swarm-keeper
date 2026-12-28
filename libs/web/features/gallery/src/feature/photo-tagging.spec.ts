import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, TagsApi, provideWebCore } from '@swarm-keeper/web-core';
import { Subject, firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { FakeTagsApi } from '../data-access/testing';
import { PhotoTagging } from './photo-tagging';
import { fileLoader } from './testing';

async function setup() {
  const api = new FakeTagsApi();
  const undo = new Subject<void>();
  const snack = vi.fn((message: string, action?: string) => {
    void [message, action];
    return { onAction: () => undo, dismiss: vi.fn() };
  });
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: TagsApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  await firstValueFrom(TestBed.inject(TranslocoService).load('gallery/en'));
  const tagging = TestBed.inject(PhotoTagging);
  const said = () => snack.mock.calls.map(([message, action]) => [message, action]);
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return { api, tagging, undo, said, settle };
}

describe('PhotoTagging', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('one photo: quiet when all is well, unless an Undo is wanted', async () => {
    const { api, tagging, undo, said, settle } = await setup();
    api.tags['a'] = ['Дача'];
    await tagging.one('a', { add: ['Лето'], remove: [] }, false);
    expect(said()).toEqual([]);
    await tagging.one('a', { add: [], remove: ['дача'] }, true);
    expect(said()).toEqual([['Tags changed on 1 photo', 'Undo']]);
    undo.next();
    await settle();
    expect(api.tags['a']).toEqual(['Лето', 'Дача']);
    expect(said()).toHaveLength(1);
  });

  it('nothing changed: nothing to undo', async () => {
    const { tagging, said } = await setup();
    await tagging.one('a', { add: [], remove: ['Дача'] }, true);
    expect(said()).toEqual([]);
  });

  it('says why a tag was not added, and that the tags could not be brought back', async () => {
    const { api, tagging, undo, said, settle } = await setup();
    api.tags['a'] = ['Дача'];
    await tagging.one('a', { add: [], remove: ['Дача'] }, true);
    api.before = () => {
      throw { status: 409, error: { code: 'TOO_MANY_TAGS', params: { id: 'a' } } };
    };
    await tagging.one('a', { add: ['Лето'], remove: [] }, true);
    api.before = () => {
      throw { status: 0 };
    };
    await tagging.one('a', { add: ['Лето'], remove: [] }, true);
    undo.next();
    await settle();
    expect(said().slice(1)).toEqual([
      ['A photo can have at most 20 tags', undefined],
      ["Couldn't change the tags. Try again", undefined],
      ["Couldn't bring the tags back", undefined],
    ]);
  });
});
