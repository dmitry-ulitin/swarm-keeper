import { Component, type ElementRef, computed, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdPlace } from './hold-place';

/** Tiles in one column, scrolled by 1000px; the heading ends at 100px. */
@Component({
  template: `<section #container>
    <header #heading data-top="60" data-bottom="100"></header>
    @for (tile of tiles(); track tile.id) {
      <div [attr.data-id]="tile.id" [attr.data-top]="tile.top"></div>
    }
  </section>`,
})
class Page {
  readonly rowHeight = signal(200);
  readonly tiles = computed(() =>
    Array.from({ length: 20 }, (_, n) => ({ id: `t${n}`, top: n * this.rowHeight() - 1000 })),
  );
  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  constructor() {
    holdPlace({ container: this.container, heading: this.heading, rowHeight: this.rowHeight });
  }
}

describe('holdPlace', () => {
  afterEach(() => vi.restoreAllMocks());

  it('scrolls so the first photo under the heading stays where it was', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const at = (name: string) => Number(this.getAttribute(name));
      return { top: at('data-top'), bottom: at('data-bottom') } as DOMRect;
    });
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    expect(scrollBy).not.toHaveBeenCalled();
    // t6 is at 6 * 200 - 1000 = 200px; at 300px a row it lands at 800px.
    fixture.componentInstance.rowHeight.set(300);
    await fixture.whenStable();
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 600, behavior: 'instant' });
  });
});
