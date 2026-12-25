import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { monthName } from './month-name';

/** A month group's heading: its name in the interface language and how much it holds. */
@Component({
  selector: 'sk-month-heading',
  imports: [TranslocoPipe],
  template: `
    <h2 class="name">{{ name() }}</h2>
    <p class="counts">
      @if (photos() > 0) {
        <span class="count">{{ 'gallery.month.photos' | transloco: { count: photos() } }}</span>
      }
      @if (videos() > 0) {
        <span class="count">{{ 'gallery.month.videos' | transloco: { count: videos() } }}</span>
      }
    </p>
  `,
  styles: `
    :host {
      display: block;
      margin-block: var(--space-4) var(--space-2);
      // The timeline lays months out by this height: one line each.
      white-space: nowrap;
    }
    .name,
    .counts {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .name {
      margin: 0;
      font-size: var(--fa-fs-title);
      line-height: var(--fa-lh-title);
    }
    .counts {
      margin: 0;
      color: var(--ink-muted);
      font-size: var(--fa-fs-caption);
      line-height: var(--fa-lh-caption);
    }
    // The separator is decoration, not text: templates carry no literal characters.
    .count + .count::before {
      content: ', ';
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MonthHeading {
  /** `YYYY-MM`. */
  readonly month = input.required<string>();
  readonly photos = input(0);
  readonly videos = input(0);
  readonly lang = input('en');

  protected readonly name = computed(() => monthName(this.month(), this.lang()));
}
