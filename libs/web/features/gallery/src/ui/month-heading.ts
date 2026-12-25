import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { GroupRing, type GroupState } from '@swarm-keeper/web-ui';
import { monthName } from './month-name';

/**
 * A month group's heading: its name in the interface language and how much it holds. A selectable
 * month has a ring before its name: under the pointer or with the focus, and on every month while
 * the page is selecting.
 */
@Component({
  selector: 'sk-month-heading',
  imports: [GroupRing, TranslocoPipe],
  template: `
    <div class="line">
      @if (selectable()) {
        <sk-group-ring
          [state]="state()"
          [label]="'tiles.selectGroup' | transloco: { name: name() }"
          [tab]="ringTab()"
          (toggled)="toggled.emit()"
        />
      }
      <h2 class="name">{{ name() }}</h2>
    </div>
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
    // The ring is taller than the line and hangs over it evenly: the heading keeps its height.
    .line {
      display: flex;
      align-items: center;
      block-size: var(--fa-lh-title);
    }
    // Out of sight it takes no room, but the keyboard still gets there.
    sk-group-ring {
      inline-size: 0;
      opacity: 0;
      pointer-events: none;
    }
    :host(.selecting) sk-group-ring,
    :host(:focus-within) sk-group-ring {
      inline-size: auto;
      margin-inline-end: var(--space-2);
      opacity: 1;
      pointer-events: auto;
    }
    @media (hover: hover) {
      :host(:hover) sk-group-ring {
        inline-size: auto;
        margin-inline-end: var(--space-2);
        opacity: 1;
        pointer-events: auto;
      }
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
  host: { '[class.selecting]': 'selecting()' },
})
export class MonthHeading {
  /** `YYYY-MM`. */
  readonly month = input.required<string>();
  readonly photos = input(0);
  readonly videos = input(0);
  readonly lang = input('en');
  /** The month can be selected as a whole. */
  readonly selectable = input(false);
  readonly state = input<GroupState>('none');
  /** Something on the page is selected: the ring stays visible. */
  readonly selecting = input(false);
  readonly ringTab = input<0 | -1>(-1);
  /** The ring was pressed. */
  readonly toggled = output<void>();

  protected readonly name = computed(() => monthName(this.month(), this.lang()));
}
