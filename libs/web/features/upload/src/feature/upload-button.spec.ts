import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UploadHub, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { UploadQueue } from '../data-access';
import { fileLoader } from './testing';
import { UploadButton } from './upload-button';

async function render() {
  const add = vi.fn(async () => 1);
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      { provide: UploadQueue, useValue: { add } },
    ],
  });
  const fixture = TestBed.createComponent(UploadButton);
  await fixture.whenStable();
  const input = () =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-test="upload-input"]',
    )!;
  const pick = (file: File) => {
    Object.defineProperty(input(), 'files', { value: [file], configurable: true });
    input().dispatchEvent(new Event('change'));
  };
  return { fixture, input, pick, add, hub: TestBed.inject(UploadHub) };
}

describe('UploadButton', () => {
  it('picks photos, videos and PDFs into the queue', async () => {
    const { input, pick, add } = await render();
    expect(input().getAttribute('accept')).toBe('image/*,video/*,application/pdf,.zip');
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    pick(file);
    expect(add).toHaveBeenCalledWith([file], undefined);
  });

  it('on a documents page, picks PDFs and images as documents', async () => {
    const { fixture, input, pick, add, hub } = await render();
    hub.uploadDocumentsHere(TestBed.inject(DestroyRef));
    await fixture.whenStable();
    expect(input().getAttribute('accept')).toBe('application/pdf,image/*,.zip');
    const file = new File(['x'], 'passport.jpg', { type: 'image/jpeg' });
    pick(file);
    expect(add).toHaveBeenCalledWith([file], 'document');
  });
});
