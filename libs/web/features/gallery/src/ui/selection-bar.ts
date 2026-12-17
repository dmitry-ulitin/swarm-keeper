import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoPipe } from '@jsverse/transloco';

/**
 * Takes the page header's place while tiles are selected: how many, clear, Add to album or
 * Remove from album, who sees them, and Delete.
 */
@Component({
  selector: 'sk-selection-bar',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe, MatTooltipModule],
  templateUrl: './selection-bar.html',
  styleUrl: './selection-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SelectionBar {
  readonly count = input.required<number>();
  /** Every selected item may be deleted by the caller; otherwise Delete is not offered. */
  readonly canDelete = input(false);
  /** The caller owns every selected item and some are private: offer Show to family. */
  readonly canShare = input(false);
  /** The caller owns every selected item and some are the family's: offer Make private. */
  readonly canHide = input(false);
  /** In an album: the caller may take every selected item out of it. */
  readonly canRemove = input(false);
  /** Offer Add to album (the timeline). */
  readonly canAddToAlbum = input(false);
  readonly clear = output<void>();
  readonly delete = output<void>();
  readonly share = output<void>();
  readonly hide = output<void>();
  readonly remove = output<void>();
  readonly addToAlbum = output<void>();
}
