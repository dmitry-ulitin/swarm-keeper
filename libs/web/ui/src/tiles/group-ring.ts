import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

/** How much of a group of photos is selected. */
export type GroupState = 'none' | 'some' | 'all';

export function groupState(selected: number, total: number): GroupState {
  if (selected === 0) return 'none';
  return selected >= total ? 'all' : 'some';
}

/**
 * The ring that selects a whole group of photos (a month, a day in the trash): a check when all
 * of it is selected, a dash when only some is. The heading decides when it shows.
 */
@Component({
  selector: 'sk-group-ring',
  imports: [MatIconModule],
  template: `
    <button
      type="button"
      data-test="group-ring"
      [class.on]="state() !== 'none'"
      [tabindex]="tab()"
      [attr.aria-pressed]="state() === 'some' ? 'mixed' : state() === 'all'"
      [attr.aria-label]="label()"
      (click)="toggled.emit()"
    >
      @if (state() !== 'none') {
        <mat-icon [svgIcon]="state() === 'all' ? 'check' : 'remove'" aria-hidden="true" />
      }
    </button>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
    }
    button {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      inline-size: var(--space-6);
      block-size: var(--space-6);
      padding: 0;
      border: var(--focus-ring-width) solid var(--ink-muted);
      border-radius: var(--radius-full);
      background: transparent;
      color: var(--on-brand);
      cursor: pointer;
    }
    button.on {
      border-color: var(--selection);
      background: var(--selection);
    }
    mat-icon {
      inline-size: var(--space-4);
      block-size: var(--space-4);
      font-size: var(--space-4);
    }
    // A finger needs more room than the ring takes. The inset counts from inside the border.
    @media (pointer: coarse) {
      button::after {
        content: '';
        position: absolute;
        inset: calc((var(--space-6) - var(--hit-target-touch)) / 2 - var(--focus-ring-width));
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupRing {
  readonly state = input.required<GroupState>();
  /** What the ring selects, by name: "Select July 2024". */
  readonly label = input.required<string>();
  /** Its `tabindex`: tiles and their groups are one tab stop together (`TileKeys`). */
  readonly tab = input<0 | -1>(0);
  readonly toggled = output<void>();
}
