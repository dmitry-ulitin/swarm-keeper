import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { SharePrivateDialog } from '../ui';
import { fileLoader } from './testing';

async function render(mode: 'add' | 'album') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      fileLoader,
      provideTranslocoScope('gallery'),
      { provide: MAT_DIALOG_DATA, useValue: { count: 2, mode } },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('ru');
  const fixture = TestBed.createComponent(SharePrivateDialog);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('SharePrivateDialog', () => {
  it('stacks its three answers, the main one first and Cancel last, so long labels never overflow', async () => {
    for (const mode of ['add', 'album'] as const) {
      const el = await render(mode);
      const stack = el.querySelector('[data-test="share-choices"]');
      expect(stack?.classList).toContain('stack');
      const order = [...stack!.querySelectorAll('button')].map((b) => b.dataset['test']);
      expect(order).toEqual(['share-yes', 'share-keep', 'share-cancel']);
      // Focus starts on Cancel, never on the answer that shows private photos: Enter is safe.
      expect(el.querySelector('[cdkFocusInitial]')?.getAttribute('data-test')).toBe('share-cancel');
    }
  });
});
