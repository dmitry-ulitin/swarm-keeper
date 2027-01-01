import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import type { Album } from '../data-access';
import { AddToAlbumDialog } from '../ui';
import { UI, anAlbum, fileLoader, literalText, spoken } from './testing';

async function render(albums: Album[], personal = false) {
  TestBed.resetTestingModule();
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: { albums, personal } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(AddToAlbumDialog);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(test: string) =>
    el.querySelector<T>(`[data-test="${test}"]`);
  const type = async (value: string) => {
    const input = q<HTMLInputElement>('add-new-title')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
  };
  return { el, q, close, fixture, type };
}

describe('AddToAlbumDialog', () => {
  it('lists the albums with their counts; picking one closes with it', async () => {
    const { el, close } = await render([
      anAlbum('a', { title: 'Summer', count: 12, coverAssetId: 'p1', coverPictureVersion: 3 }),
      anAlbum('b', { title: 'Mine', visibility: 'private', count: 1 }),
    ]);
    const options = [...el.querySelectorAll<HTMLElement>('[data-test="add-album-option"]')];
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Summer 12 photos',
      'Mine 1 photo',
    ]);
    expect(options[0]?.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/assets/p1/thumb?size=256&v=3',
    );
    expect(options[1]?.querySelector('[data-test="album-private"]')).not.toBeNull();
    options[1]!.click();
    expect(close).toHaveBeenCalledWith({ albumId: 'b' });
  });

  it('says whether only you see a private album, or friends too by a link', async () => {
    const { el } = await render([
      anAlbum('a', { visibility: 'private' }),
      anAlbum('b', { visibility: 'private', linkOpen: true }),
      anAlbum('c', { linkOpen: true }),
    ]);
    const options = [...el.querySelectorAll('[data-test="add-album-option"]')];
    expect(options.map((o) => spoken(o.querySelector('[data-test="album-private"]')))).toEqual([
      'Only you see this album',
      'Private album',
      null,
    ]);
  });

  it('with no albums says so and still offers a new one', async () => {
    const { q } = await render([]);
    expect(q('add-empty')).not.toBeNull();
    expect(q('add-new')).not.toBeNull();
  });

  it('a new album needs a title of at most 200 characters', async () => {
    const { q, close, fixture, type } = await render([anAlbum('a')]);
    q('add-new')!.click();
    await fixture.whenStable();
    expect(q('add-album-option')).toBeNull();
    const create = q<HTMLButtonElement>('add-create')!;
    expect(create.disabled).toBe(true);
    await type('x'.repeat(201));
    expect(q('add-too-long')).not.toBeNull();
    expect(create.disabled).toBe(true);
    await type('  Trip  ');
    expect(create.disabled).toBe(false);
    (q('add-private-choice')!.querySelector('input') as HTMLInputElement).click();
    await fixture.whenStable();
    create.click();
    expect(close).toHaveBeenCalledWith({ create: { title: 'Trip', visibility: 'private' } });
  });

  it('templates have no literal text', () => {
    expect(literalText(`${UI}/add-to-album.dialog.html`)).toBe('');
  });

  it('in a personal archive albums have no lock, and a new one is private unasked', async () => {
    const { q, el, close, fixture, type } = await render(
      [anAlbum('b', { visibility: 'private' })],
      true,
    );
    expect(q('album-private')).toBeNull();
    q('add-new')!.click();
    await fixture.whenStable();
    expect(el.querySelector('mat-radio-group')).toBeNull();
    await type('Trip');
    q('add-create')!.click();
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith({ create: { title: 'Trip', visibility: 'private' } });
  });
});
