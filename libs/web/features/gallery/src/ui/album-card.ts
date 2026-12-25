import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/** What a card shows of an album (the API's `Album` fits). */
export interface AlbumCardData {
  id: string;
  title: string;
  visibility: 'private' | 'family';
  coverAssetId: string | null;
  count: number;
}

/** One album in the albums grid: its cover, title, how many photos, and a lock when private. */
@Component({
  selector: 'sk-album-card',
  imports: [MatIconModule, RouterLink, TranslocoPipe],
  templateUrl: './album-card.html',
  styleUrl: './album-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlbumCard {
  readonly album = input.required<AlbumCardData>();
  /** A private album carries a lock: off where nobody else is in the family. */
  readonly locks = input(true);
  protected readonly cover = computed(() => {
    const id = this.album().coverAssetId;
    return id ? `/api/v1/assets/${id}/thumb?size=512` : null;
  });
}
