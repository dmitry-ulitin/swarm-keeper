import { Component, type ElementRef, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNearEnd } from './near-end';

/** Reports the sentinel once per `observe`, as the browser does; later only on a change. */
class Observer {
  static visible = true;
  static live = 0;
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    Observer.live++;
    this.callback([{ isIntersecting: Observer.visible }]);
  }
  disconnect() {
    Observer.live--;
  }
}

@Component({
  template: `@if (more()) {
    <div #sentinel></div>
  }`,
})
class Page {
  readonly more = signal(true);
  readonly items = signal<number[]>([1]);
  readonly loadMore = vi.fn();
  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  constructor() {
    loadNearEnd({ sentinel: this.sentinel, items: this.items, loadMore: this.loadMore });
  }
}

describe('loadNearEnd', () => {
  beforeEach(() => {
    Observer.visible = true;
    Observer.live = 0;
    vi.stubGlobal('IntersectionObserver', Observer);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function render() {
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    return { fixture, page: fixture.componentInstance };
  }

  it('asks again after a page that left the end in view', async () => {
    const { fixture, page } = await render();
    expect(page.loadMore).toHaveBeenCalledTimes(1);
    page.items.set([1, 2]);
    await fixture.whenStable();
    expect(page.loadMore).toHaveBeenCalledTimes(2);
    expect(Observer.live).toBe(1);
  });

  it('does not ask again when a load brought nothing (it failed)', async () => {
    const { fixture, page } = await render();
    page.items.set(page.items());
    await fixture.whenStable();
    expect(page.loadMore).toHaveBeenCalledTimes(1);
  });

  it('waits while the end is far away, and stops once everything is loaded', async () => {
    Observer.visible = false;
    const { fixture, page } = await render();
    expect(page.loadMore).not.toHaveBeenCalled();
    page.more.set(false);
    await fixture.whenStable();
    expect(Observer.live).toBe(0);
  });
});
