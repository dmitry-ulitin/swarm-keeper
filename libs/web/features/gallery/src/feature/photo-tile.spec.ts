import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import type { TimelineItem } from '../data-access';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it } from 'vitest';
import { PhotoTile } from '../ui';
import { UI, fileLoader, literalText, tile } from './testing';

async function render(item: TimelineItem, lang: 'en' | 'ru' = 'en') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(PhotoTile);
  fixture.componentRef.setInput('item', item);
  fixture.componentRef.setInput('lang', lang);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, fixture };
}

describe('PhotoTile', () => {
  it('uses the stable thumb URL with a 256/512 srcset, lazy loading and an alt with name and date', async () => {
    const { el } = await render(
      tile('id1', '2024-03-02T10:00:00.000', {
        originalName: 'IMG_1.HEIC',
        takenAt: { local: '2024-03-02T10:00:00.000', offset: null },
      }),
    );
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/v1/assets/id1/thumb?size=256');
    expect(img.getAttribute('srcset')).toBe(
      '/api/v1/assets/id1/thumb?size=256 1x, /api/v1/assets/id1/thumb?size=512 2x',
    );
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('alt')).toBe('IMG_1.HEIC, Mar 2, 2024');
    expect(el.querySelector('[data-test="photo-tile"]')?.getAttribute('data-status')).toBe('ready');
  });

  it('shows Processing… while processing', async () => {
    const { el } = await render(tile('id1', '2024-03-02T10:00:00.000', { status: 'processing' }));
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('Processing…');
  });

  it('shows a duration badge on videos', async () => {
    const { el } = await render(
      tile('v', '2024-03-02T10:00:00.000', { kind: 'video', durationMs: 84_000 }),
    );
    expect(el.querySelector('[data-test="duration"]')?.textContent?.trim()).toBe('1:24');
    const { el: long } = await render(
      tile('v', '2024-03-02T10:00:00.000', { kind: 'video', durationMs: 3_725_000 }),
    );
    expect(long.querySelector('[data-test="duration"]')?.textContent?.trim()).toBe('1:02:05');
  });

  it('shows the type icon when the thumb fails', async () => {
    const { el, fixture } = await render(tile('v', '2024-03-02T10:00:00.000', { kind: 'video' }));
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(el.querySelector('img')).toBeNull();
    expect(
      el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ?? el.innerHTML,
    ).toContain('movie');
    const { el: failed } = await render(tile('f', '2024-03-02T10:00:00.000', { status: 'failed' }));
    expect(failed.querySelector('img')).toBeNull();
    expect(failed.querySelector('mat-icon')).not.toBeNull();
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/photo-tile.html`)).toBe('');
  });
});
