import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/** One year or month of the archive: its cover, name and counts, leading to the level below. */
@Component({
  selector: 'sk-period-card',
  imports: [MatIconModule, RouterLink, TranslocoPipe],
  templateUrl: './period-card.html',
  styleUrl: './period-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeriodCard {
  readonly name = input.required<string>();
  /** A month's year: it is in the heading above, so here only a screen reader says it. */
  readonly year = input<string | null>(null);
  readonly photos = input(0);
  readonly videos = input(0);
  /** The asset whose preview is shown. */
  readonly cover = input<string | null>(null);
  /** Where the card leads, and the place to open there; the filter goes along. */
  readonly path = input.required<string>();
  readonly at = input.required<string>();

  /** The photo may have been deleted or hidden since the covers were read. */
  protected readonly broken = linkedSignal({ source: this.cover, computation: () => false });
  protected readonly picture = computed(() => {
    const id = this.cover();
    return id && !this.broken() ? `/api/v1/assets/${id}/thumb?size=512` : null;
  });
}
