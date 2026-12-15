import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
import { UploadQueue } from '../data-access';
import { fakeQueue, fileLoader, item } from './testing';
import { UploadIndicator } from './upload-indicator';

async function render(queue: ReturnType<typeof fakeQueue>) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      fileLoader,
      { provide: UploadQueue, useValue: queue },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(UploadIndicator);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, fixture };
}

describe('UploadIndicator', () => {
  it('is hidden when idle and links to /upload with the active count while uploading', async () => {
    const queue = fakeQueue([item({ step: 'done' })]);
    const { el, fixture } = await render(queue);
    expect(el.querySelector('[data-test="upload-indicator"]')).toBeNull();
    queue.items.set([
      item({ step: 'uploading' }),
      item({ step: 'waiting' }),
      item({ step: 'done' }),
    ]);
    queue.progress.set(0.4);
    await fixture.whenStable();
    const link = el.querySelector('[data-test="upload-indicator"]')!;
    expect(link.getAttribute('href')).toBe('/upload');
    expect(link.textContent?.trim()).toBe('2');
    expect(link.getAttribute('aria-label')).toBe('Uploading 2 files, 40%');
  });
});
