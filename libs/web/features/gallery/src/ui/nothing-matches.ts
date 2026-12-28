import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';

/** In place of the photos when none match the filter, or the search. */
@Component({
  selector: 'sk-nothing-matches',
  imports: [MatButtonModule, TranslocoPipe],
  template: `
    @if (q()) {
      <h2>{{ 'gallery.search.none.title' | transloco: { q: q() } }}</h2>
    } @else {
      <h2>{{ 'gallery.filter.none.title' | transloco }}</h2>
    }
    <button matButton="outlined" type="button" data-test="none-clear" (click)="cleared.emit()">
      @if (!q()) {
        {{ 'gallery.filter.none.clear' | transloco }}
      } @else if (filtered()) {
        {{ 'gallery.search.none.clearAll' | transloco }}
      } @else {
        {{ 'gallery.search.none.clear' | transloco }}
      }
    </button>
  `,
  styles: `
    :host {
      display: block;
      padding: var(--space-8) var(--space-4);
      color: var(--ink-muted);
      text-align: center;
    }
    h2 {
      margin: 0 0 var(--space-2);
      color: var(--ink);
      font-size: var(--fa-fs-title);
      overflow-wrap: anywhere;
    }
    // Never too small for a finger.
    @media (pointer: coarse) {
      :host {
        --mat-button-outlined-container-height: var(--hit-target-touch);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'timeline-none' },
})
export class NothingMatches {
  /** What was searched for; '': nothing. */
  readonly q = input('');
  /** A condition of the filter is on. */
  readonly filtered = input(false);
  readonly cleared = output<void>();
}
