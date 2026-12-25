import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Condition } from './filter-panel';

/**
 * The conditions that are on: pressing one takes it off.
 * t(gallery.filter.chip.show.mine, gallery.filter.chip.show.private,
 * gallery.filter.chip.uploaded.day, gallery.filter.chip.uploaded.week,
 * gallery.filter.chip.uploaded.month, gallery.filter.chip.kind.photo,
 * gallery.filter.chip.kind.video)
 */
@Component({
  selector: 'sk-filter-chips',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './filter-chips.html',
  styleUrl: './filter-chips.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FilterChips {
  readonly active = input.required<readonly Condition[]>();
  readonly disabled = input(false);
  /** The key of the condition to take off. */
  readonly removed = output<string>();
  readonly cleared = output<void>();
}
