import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';

/** The asset whose preview stands for a period (the store's covers fit). */
export interface PeriodCover {
  assetId: string;
  pictureVersion: number;
}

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
  readonly cover = input<PeriodCover | null>(null);
  /** Where the card leads, and the place to open there; the filter goes along. */
  readonly path = input.required<string>();
  readonly at = input.required<string>();

  /** The photo may have been deleted or hidden since the covers were read. */
  protected readonly broken = linkedSignal({ source: () => this.url(), computation: () => false });
  private readonly url = computed(() => {
    const cover = this.cover();
    return cover && pictureUrl(cover.assetId, 'thumb', cover.pictureVersion, 512);
  });
  protected readonly picture = computed(() => (this.broken() ? null : this.url()));
}
