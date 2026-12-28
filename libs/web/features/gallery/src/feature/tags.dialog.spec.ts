import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagsDialog, type TagsDialogData } from '../ui';
import { UI, fileLoader, literalText } from './testing';

async function render(data: Partial<TagsDialogData> = {}) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: { count: 48, tags: [], suggestions: [], ...data } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(TagsDialog);
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const text = (e: Element) => e.textContent.replace(/\s+/g, ' ').trim();
  const rows = () => [...el.querySelectorAll('[data-test="tags-row"]')].map(text);
  const labels = () =>
    [...el.querySelectorAll('[data-test="tags-row"] button')].map((b) =>
      b.getAttribute('aria-label'),
    );
  const press = async (label: string) => {
    el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
    await settle();
  };
  const q = <T extends HTMLElement>(name: string) => el.querySelector<T>(`[data-test="${name}"]`)!;
  const type = async (value: string) => {
    const field = q<HTMLInputElement>('tag-field');
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const save = () => q<HTMLButtonElement>('tags-save');
  const saved = async () => {
    save().click();
    await settle();
    return close.mock.lastCall?.[0];
  };
  return { el, rows, labels, press, q, type, save, saved, close };
}

const TAGS = [
  { name: 'Дача', count: 48 },
  { name: 'Волга', count: 12 },
];

describe('TagsDialog', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('lists the tags, most used first: on all, on 12 of 48; the plus only where some lack it', async () => {
    const { el, rows, labels } = await render({ tags: TAGS });
    expect(el.querySelector('h2')!.textContent).toBe('Tags of 48 photos');
    expect(rows()).toEqual(['Дача on all', 'Волга on 12 of 48']);
    expect(labels()).toEqual(['Take Дача off all', 'Put Волга on all', 'Take Волга off all']);
  });

  it('cross, plus and Leave as it is; Save gives only what was touched', async () => {
    const { el, rows, press, saved } = await render({
      tags: [...TAGS, { name: 'Лето', count: 1 }, { name: 'Река', count: 1 }],
    });
    await press('Take Дача off all');
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Leave Дача as it is');
    await press('Put Волга on all');
    await press('Take Лето off all');
    expect(rows()).toEqual([
      'Дача will be removed',
      'Волга will be on all',
      'Лето will be removed',
      'Река on 1 of 48',
    ]);
    await press('Leave Лето as it is');
    expect(rows()[2]).toBe('Лето on 1 of 48');
    expect(el.contains(document.activeElement)).toBe(true);
    expect(await saved()).toEqual({ add: ['Волга'], remove: ['Дача'] });
  });

  it('typing a tag that is listed puts it on all instead of listing it twice, in any case', async () => {
    const { rows, press, type, saved } = await render({ tags: TAGS });
    await type('волга,');
    expect(rows()).toEqual(['Дача on all', 'Волга will be on all']);
    // On all already: there is nothing to do, but it is no longer taken off.
    await press('Take Дача off all');
    await type('ДАЧА,');
    expect(rows()[0]).toBe('Дача on all');
    await type('Море, море,');
    expect(rows().slice(2)).toEqual(['Море will be on all']);
    expect(await saved()).toEqual({ add: ['Волга', 'Море'], remove: [] });
  });

  it('a new tag can be let go again', async () => {
    const { rows, press, type, q, save } = await render({ tags: TAGS });
    await type('Море,');
    await press('Remove the tag Море');
    expect(rows()).toHaveLength(2);
    expect(document.activeElement).toBe(q('tag-field'));
    expect(save().disabled).toBe(true);
  });

  it('a tag typed and not entered is added by Save', async () => {
    const { type, saved } = await render({ tags: TAGS });
    await type(' Море ');
    expect(await saved()).toEqual({ add: ['Море'], remove: [] });
  });

  it('Save with only a tag typed that is on all already changes nothing', async () => {
    const { type, saved, close } = await render({ tags: TAGS });
    await type('дача');
    await saved();
    expect(close).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('Save is off until something is touched or typed; at 20 added or 20 removed no more are taken', async () => {
    const tags = Array.from({ length: 21 }, (_, i) => ({ name: `t${i}`, count: 1 }));
    const { press, type, q, save, labels, el } = await render({ tags });
    expect(save().disabled).toBe(true);
    await type(' ');
    expect(save().disabled).toBe(true);
    await type('x');
    expect(save().disabled).toBe(false);
    await type('');
    expect(save().disabled).toBe(true);
    expect(q('tags-limit')).toBeNull();
    for (let i = 0; i < 20; i++) await press(`Take t${i} off all`);
    expect(q('tags-limit').textContent.trim()).toBe('At most 20 tags at a time');
    expect(el.querySelector<HTMLButtonElement>('[aria-label="Take t20 off all"]')!.disabled).toBe(
      true,
    );
    // It can still be put on all.
    await press('Put t20 on all');
    expect(labels().at(-1)).toBe('Leave t20 as it is');
    await type(Array.from({ length: 25 }, (_, i) => `n${i},`).join(''));
    expect(q<HTMLInputElement>('tag-field').disabled).toBe(true);
    save().click();
    TestBed.tick();
    expect(q('tags-limit')).not.toBeNull();
  });

  it('what is given by Save is never more than the server takes', async () => {
    const { type, saved } = await render();
    await type(Array.from({ length: 25 }, (_, i) => `n${i},`).join(''));
    const { add, remove } = await saved();
    expect([add.length, remove.length]).toEqual([20, 0]);
  });

  it('Cancel closes with nothing', async () => {
    const { q, press, close } = await render({ tags: TAGS });
    await press('Take Дача off all');
    q('tags-cancel').click();
    expect(close).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('no literal text in templates', () => {
    expect(literalText(`${UI}/tags.dialog.html`)).toBe('');
  });
});
