import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/**
 * How the photos page looks at the archive: a tile per year, per month, every
 * photo, or where they were taken.
 */
export type Level = 'years' | 'months' | 'all' | 'map';

/** What the address of the map has and the other levels do without. */
export const OFF_THE_MAP = { view: null, near: null, place: null };

/**
 * Years, Months, All photos or Map. Links, as each is an address of its own; they carry the filter
 * and the place in the archive along. What is open on the map stays on the map.
 */
@Component({
  selector: 'sk-level-switch',
  imports: [RouterLink, TranslocoPipe],
  template: `
    <nav [attr.aria-label]="'gallery.levels.label' | transloco">
      @for (link of links(); track link.level) {
        <a
          [routerLink]="link.path"
          [queryParams]="link.params"
          queryParamsHandling="merge"
          [state]="{ switched: true }"
          [attr.data-test]="'level-' + link.level"
          [attr.aria-current]="link.level === level() ? 'page' : null"
          >{{ 'gallery.levels.' + link.level | transloco }}</a
        >
      }
    </nav>
  `,
  styles: `
    // As tall as the buttons beside it, borders and all (see the tile size switch).
    :host {
      display: block;
      --switch-h: min(var(--fa-control-h), var(--hit-target-touch));
    }
    @media (pointer: coarse) {
      :host {
        --switch-h: var(--hit-target-touch);
      }
    }
    nav {
      display: flex;
      box-sizing: border-box;
      block-size: var(--switch-h);
      overflow: hidden;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-full);
    }
    a {
      display: flex;
      flex: 1 0 auto;
      align-items: center;
      justify-content: center;
      padding-inline: var(--space-3);
      color: var(--ink);
      font-size: var(--fa-fs-label);
      font-weight: var(--type-label-weight);
      text-decoration: none;
      white-space: nowrap;
    }
    a + a {
      border-inline-start: 1px solid var(--border-strong);
    }
    a:hover {
      background: var(--surface-200);
    }
    a[aria-current] {
      background: var(--brand-container);
      color: var(--on-brand-container);
    }
    a:focus-visible {
      outline: var(--focus-ring-width) solid var(--focus-ring);
      outline-offset: calc(-1 * var(--focus-ring-width));
      border-radius: var(--radius-full);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LevelSwitch {
  readonly level = input.required<Level>();
  /** The year or month on the screen. */
  readonly at = input<string | null>(null);
  /** The page was reached from the switch: the keyboard goes on from it. */
  readonly focused = input(false);

  /** t(gallery.levels.years, gallery.levels.months, gallery.levels.all, gallery.levels.map) */
  protected readonly links = computed(() => {
    const at = this.at();
    const left = this.level() === 'map' ? OFF_THE_MAP : {};
    return [
      { level: 'years', path: '/years', params: { ...left, at: at && at.slice(0, 4) } },
      { level: 'months', path: '/months', params: { ...left, at } },
      { level: 'all', path: '/', params: { ...left, at } },
      { level: 'map', path: '/map', params: { at } },
    ];
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => {
      if (!this.focused() || document.activeElement !== document.body) return;
      host.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true });
    });
  }
}
