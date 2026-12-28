import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService, provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, TagsApi, provideWebCore } from '@swarm-keeper/web-core';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { FakeTagsApi } from '../data-access/testing';
import { TagsDialog, type TagsDialogData, type TagsDialogResult } from '../ui';
import { PhotoTagging } from './photo-tagging';
import { fileLoader } from './testing';

async function setup(answer?: TagsDialogResult) {
  const api = new FakeTagsApi();
  const undo = new Subject<void>();
  const snack = vi.fn((message: string, action?: string) => {
    void [message, action];
    return { onAction: () => undo, dismiss: vi.fn() };
  });
  const asked = vi.fn((component: unknown, config: { data: TagsDialogData }) => {
    void [component, config];
    return { afterClosed: () => of(answer) };
  });
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: TagsApi, useValue: api },
      { provide: MatSnackBar, useValue: { open: snack } },
      { provide: MatDialog, useValue: { open: asked } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  await firstValueFrom(TestBed.inject(TranslocoService).load('gallery/en'));
  const tagging = TestBed.inject(PhotoTagging);
  const said = () => snack.mock.calls.map(([message, action]) => [message, action]);
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return { api, tagging, undo, said, settle, asked };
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

  const ids = Array.from({ length: 501 }, (_, i) => `m${i}`);

  it('adds up the counts of 501 photos over two requests, in any case', async () => {
    const { api, tagging, asked } = await setup();
    for (const id of ids) api.tags[id] = ['Лето'];
    api.tags['m0'] = ['Дача', 'Лето'];
    api.tags['m500'] = ['дача'];
    api.names = ['Лето', 'Паспорт'];
    expect(await tagging.selection(ids)).toEqual([]);
    expect(api.counted.map((part) => part.length)).toEqual([500, 1]);
    expect(asked).toHaveBeenCalledOnce();
    expect(asked.mock.calls[0]![0]).toBe(TagsDialog);
    expect(asked.mock.calls[0]![1].data).toEqual({
      count: 501,
      tags: [
        { name: 'Лето', count: 500 },
        { name: 'Дача', count: 2 },
      ],
      suggestions: ['Лето', 'Паспорт'],
    });
    expect(api.sent).toEqual([]);
  });

  it('says how many changed and offers Undo; Undo puts everything back', async () => {
    const { api, tagging, undo, said, settle } = await setup({ add: ['Море'], remove: ['Лето'] });
    api.tags = { a: ['Лето'], b: ['Море', 'лето'], c: ['Море'] };
    const before = structuredClone(api.tags);
    expect(await tagging.selection(['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    // The third had nothing to change.
    expect(said()).toEqual([['Tags changed on 2 photos', 'Undo']]);
    undo.next();
    await settle();
    for (const id of ['a', 'b', 'c']) expect(api.tags[id]!.toSorted()).toEqual(before[id]);
  });

  it('partly failed: Undo is offered for what changed, and only the done ids are returned', async () => {
    const { api, tagging, undo, said, settle } = await setup({ add: ['Море'], remove: [] });
    api.before = (nth) => {
      if (nth === 2) throw { status: 409, error: { code: 'TOO_MANY_TAGS', params: {} } };
    };
    expect(await tagging.selection(ids)).toEqual(ids.slice(0, 500));
    expect(said()).toEqual([['A photo can have at most 20 tags', 'Undo']]);
    undo.next();
    await settle();
    expect(api.tags['m0']).toEqual([]);
  });

  it('all failed: says so, with nothing to undo and nothing done', async () => {
    const { api, tagging, said } = await setup({ add: ['Море'], remove: [] });
    api.before = () => {
      throw { status: 0 };
    };
    expect(await tagging.selection(['a'])).toEqual([]);
    expect(said()).toEqual([["Couldn't change the tags. Try again", undefined]]);
  });

  it('the counts cannot be read: says so and opens nothing', async () => {
    const { api, tagging, said, asked } = await setup();
    vi.spyOn(api, 'counts').mockRejectedValue({ status: 0 });
    expect(await tagging.selection(['a'])).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(said()).toEqual([["Couldn't change the tags. Try again", undefined]]);
  });

  it('asked again while the counts are read, opens one dialog', async () => {
    const { tagging, asked } = await setup();
    await Promise.all([tagging.selection(['a']), tagging.selection(['a'])]);
    expect(asked).toHaveBeenCalledOnce();
    await tagging.selection(['a']);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
