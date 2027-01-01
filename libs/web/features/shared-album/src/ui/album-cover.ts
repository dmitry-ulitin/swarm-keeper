import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';

const dayAt = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * The top of a shared album: its cover across the page with the title, the number of items and
 * their days on it. What is put inside stands beside them.
 */
@Component({
  selector: 'sk-album-cover',
  imports: [TranslocoPipe],
  templateUrl: './album-cover.html',
  styleUrl: './album-cover.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlbumCover {
  readonly title = input.required<string>();
  /** Nothing is said of 0. */
  readonly count = input.required<number>();
  /** The first and the last day of capture, `YYYY-MM-DD`; null when none is known. */
  readonly firstDay = input.required<string | null>();
  readonly lastDay = input.required<string | null>();
  /** The address of the cover's picture, or null. */
  readonly picture = input.required<string | null>();
  /** The interface language, for the days. */
  readonly lang = input.required<string>();

  /** The picture to show: none when there is none, or it did not load. */
  protected readonly shown = linkedSignal(() => this.picture());

  /** `July 3 – 9, 2026`; one day is a single date. */
  protected readonly dates = computed(() => {
    const first = this.firstDay();
    const last = this.lastDay();
    if (!first || !last) return null;
    return new Intl.DateTimeFormat(this.lang(), {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).formatRange(dayAt(first), dayAt(last));
  });
}
