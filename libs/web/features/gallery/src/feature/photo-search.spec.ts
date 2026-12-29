import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { PhotoSearch } from '../ui';
import { fileLoader } from './testing';

@Component({
  imports: [PhotoSearch],
  template: `<sk-photo-search
    [text]="text()"
    (typed)="text.set($event)"
    (entered)="entered()"
    (cleared)="cleared()"
  />`,
})
class Host {
  readonly text = signal('');
  readonly entered = vi.fn();
  readonly cleared = vi.fn(() => this.text.set(''));
}

async function render(text = '') {
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
  });
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.text.set(text);
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const field = el.querySelector<HTMLInputElement>('[data-test="photo-search"]')!;
  const cross = () => el.querySelector<HTMLButtonElement>('[data-test="photo-search-clear"]');
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    return event;
  };
  return { fixture, host: fixture.componentInstance, field, cross, press };
}

describe('PhotoSearch', () => {
  it('says what it is and what it looks through', async () => {
    const { field } = await render();
    expect(field.type).toBe('search');
    expect(field.maxLength).toBe(100);
    expect(field.getAttribute('aria-label')).toBe('Search photos');
    expect(field.placeholder).toBe('Description, tag, person, album, place');
  });

  it('gives every letter; the cross is there with text, clears it and gives the field back', async () => {
    const { fixture, host, field, cross } = await render();
    expect(cross()).toBeNull();
    field.value = 'дача';
    field.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(host.text()).toBe('дача');
    cross()!.click();
    await fixture.whenStable();
    expect(host.cleared).toHaveBeenCalledOnce();
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
    expect(cross()).toBeNull();
  });

  it('Escape clears a text, and is the page’s when there is none', async () => {
    const { fixture, host, press } = await render('дача');
    const page = vi.fn();
    document.addEventListener('keydown', page);
    expect(press('Escape').defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(host.cleared).toHaveBeenCalledOnce();
    expect(page).not.toHaveBeenCalled();
    press('Escape');
    expect(host.cleared).toHaveBeenCalledOnce();
    expect(page).toHaveBeenCalledOnce();
    document.removeEventListener('keydown', page);
  });

  it('Enter asks at once', async () => {
    const { host, press } = await render('дача');
    press('Enter');
    expect(host.entered).toHaveBeenCalledOnce();
  });
});
