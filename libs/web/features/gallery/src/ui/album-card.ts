import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';

/** What a card shows of an album (the API's `Album` fits). */
export interface AlbumCardData {
  id: string;
  title: string;
  visibility: 'private' | 'family';
  coverAssetId: string | null;
  coverPictureVersion: number;
  count: number;
  /** Friends see it by a link. */
  linkOpen: boolean;
}

/** One album in the albums grid: its cover, title, how many photos, and a lock when private, a link when open. */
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
    const { coverAssetId, coverPictureVersion } = this.album();
    return coverAssetId && pictureUrl(coverAssetId, 'thumb', coverPictureVersion, 512);
  });
}
