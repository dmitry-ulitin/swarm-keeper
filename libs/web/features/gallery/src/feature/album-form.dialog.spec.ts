import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { fileLoader } from './testing';
import { AlbumFormDialog, type AlbumFormData } from '../ui';

async function render(data: AlbumFormData) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(AlbumFormDialog);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const input = el.querySelector('[data-test="album-title"]') as HTMLInputElement;
  const type = async (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const save = () => el.querySelector('[data-test="album-save"]') as HTMLButtonElement;
  return { el, close, type, save, fixture };
}

describe('AlbumFormDialog', () => {
  it('creates with a trimmed title, family by default', async () => {
    const { el, close, type, save, fixture } = await render({ mode: 'create' });
    expect(el.querySelector('[data-test="album-visibility"]')).not.toBeNull();
    expect(save().disabled).toBe(true);
    await type('  Trip  ');
    expect(save().disabled).toBe(false);
    save().click();
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith({ title: 'Trip', visibility: 'family' });
  });

  it('blocks a blank or 201-character title', async () => {
    const { type, save } = await render({ mode: 'create' });
    await type('   ');
    expect(save().disabled).toBe(true);
    await type('x'.repeat(201));
    expect(save().disabled).toBe(true);
    await type('x'.repeat(200));
    expect(save().disabled).toBe(false);
  });

  it('only my own: the private choice', async () => {
    const { el, close, type, save, fixture } = await render({ mode: 'create' });
    await type('Mine');
    (el.querySelector('[data-test="album-private-choice"] input') as HTMLInputElement).click();
    await fixture.whenStable();
    save().click();
    expect(close).toHaveBeenCalledWith({ title: 'Mine', visibility: 'private' });
  });

  it('renames without a visibility choice, and an unchanged title cannot be saved', async () => {
    const { el, close, type, save, fixture } = await render({
      mode: 'rename',
      title: 'Trip',
      visibility: 'private',
    });
    expect(el.querySelector('[data-test="album-visibility"]')).toBeNull();
    expect(save().disabled).toBe(true);
    await type('Trip 2025');
    save().click();
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith({ title: 'Trip 2025', visibility: 'private' });
  });

  it('in a personal archive nobody is asked who sees it: only its author does', async () => {
    const { el, close, type, save, fixture } = await render({ mode: 'create', personal: true });
    expect(el.querySelector('[data-test="album-visibility"]')).toBeNull();
    await type('Trip');
    save().click();
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith({ title: 'Trip', visibility: 'private' });
  });
});
